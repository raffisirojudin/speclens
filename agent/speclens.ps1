# SpecLens device agent (Windows PowerShell 5.1+ / PowerShell 7+)
#
# Usage (from PowerShell):
#   irm http://HOST:3000/install.ps1 | iex
#   $env:SPECLENS_DRY_RUN=1; irm http://HOST:3000/install.ps1 | iex   # preview only
#
# Privacy: this agent never reads passwords, private files, serial numbers,
# environment variables or command history. Only the fields printed in the
# summary are transmitted.
#
# The whole body is wrapped in a script block so piping into `iex` does not
# leak helper variables into your session and never closes your shell.

& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $AgentVersion = '1.0.0'

    $ServerUrl = if ($env:SPECLENS_URL) { $env:SPECLENS_URL.Trim().TrimEnd('/') } else { '__SPECLENS_URL__' }
    $ServerToken = if ($env:SPECLENS_TOKEN) { $env:SPECLENS_TOKEN.Trim() } else { '__SPECLENS_TOKEN__' }
    $DryRun = ($env:SPECLENS_DRY_RUN -eq '1')

    if (-not $ServerUrl) {
        Write-Host 'SpecLens error: dashboard URL is empty. Set $env:SPECLENS_URL.' -ForegroundColor Red
        return
    }

    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    } catch { }

    function Write-Section {
        Write-Host ''
        Write-Host 'SpecLens ' -ForegroundColor Cyan -NoNewline
        Write-Host "agent v$AgentVersion" -ForegroundColor DarkGray
        Write-Host ('-' * 60) -ForegroundColor DarkGray
    }

    function Write-Info {
        param([string]$Label, [string]$Value)
        Write-Host ("  {0,-11}: " -f $Label) -ForegroundColor DarkGray -NoNewline
        Write-Host $Value
    }

    function ConvertTo-HumanSize {
        param([double]$Gib)
        if ($Gib -ge 1024) { return ('{0:N2} TiB' -f ($Gib / 1024)) }
        if ($Gib -ge 10) { return ('{0:N1} GiB' -f $Gib) }
        return ('{0:N2} GiB' -f $Gib)
    }

    function Get-DeviceId {
        $seed = $null
        try {
            $seed = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid -ErrorAction Stop).MachineGuid
        } catch { }
        if (-not $seed) {
            $mac = (Get-CimInstance Win32_NetworkAdapterConfiguration -ErrorAction SilentlyContinue |
                Where-Object { $_.MACAddress } | Select-Object -First 1).MACAddress
            $seed = "$env:COMPUTERNAME|$mac"
        }
        $sha = [System.Security.Cryptography.SHA256]::Create()
        try {
            $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes([string]$seed))
        } finally {
            $sha.Dispose()
        }
        $hex = -join ($bytes | ForEach-Object { $_.ToString('x2') })
        return "sha256:$hex"
    }

    $scanStart = Get-Date

    # ------------------------------------------------------------ collect
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
    $cpus = @(Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue)

    $osName = ([string]$os.Caption).Trim()
    if (-not $osName) { $osName = 'Windows' }
    $kernel = (([string]$os.Version).Trim() + ' build ' + ([string]$os.BuildNumber).Trim()).Trim()

    $archRaw = $env:PROCESSOR_ARCHITECTURE
    $arch = switch ($archRaw) {
        'AMD64' { 'x86_64' }
        'ARM64' { 'arm64' }
        'x86' { 'i386' }
        default { if ($archRaw) { $archRaw } else { 'unknown' } }
    }

    $cpuModel = ''
    $logical = 0
    $physical = 0
    foreach ($cpu in $cpus) {
        if (-not $cpuModel -and $cpu.Name) { $cpuModel = ([string]$cpu.Name).Trim() }
        $logical += [int]$cpu.NumberOfLogicalProcessors
        $physical += [int]$cpu.NumberOfCores
    }
    if (-not $cpuModel) { $cpuModel = 'Unknown CPU' }
    if ($logical -le 0) { $logical = [int]$env:NUMBER_OF_PROCESSORS }
    if ($logical -le 0) { $logical = 1 }

    $memoryMib = 0
    if ($cs -and $cs.TotalPhysicalMemory) {
        $memoryMib = [int64]([math]::Round([double]$cs.TotalPhysicalMemory / 1MB))
    }
    if ($memoryMib -le 0) {
        Write-Host 'SpecLens error: unable to determine total memory.' -ForegroundColor Red
        return
    }

    $gpuNames = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue |
        Where-Object { $_.Name } | ForEach-Object { ([string]$_.Name).Trim() } | Select-Object -Unique)
    $gpu = ($gpuNames -join '; ')

    $disks = @()
    foreach ($d in @(Get-CimInstance Win32_DiskDrive -ErrorAction SilentlyContinue)) {
        $sizeGib = 0
        if ($d.Size) { $sizeGib = [double]$d.Size / 1GB }
        $model = if ($d.Model) { ([string]$d.Model).Trim() } else { '' }
        $type = 'disk'
        if ($model -match 'NVMe') { $type = 'nvme' }
        elseif ($model -match 'SSD' -or [string]$d.MediaType -match 'SSD') { $type = 'ssd' }
        elseif ([string]$d.MediaType -match 'Fixed') { $type = 'hdd' }
        $disk = [ordered]@{
            name  = "disk$($d.Index)"
            size  = (ConvertTo-HumanSize -Gib $sizeGib)
            type  = $type
            removable = ([string]$d.MediaType -match 'Removable')
        }
        if ($model) { $disk.model = $model }
        $disks += $disk
    }

    $ip = $null
    try {
        $cfg = Get-NetIPConfiguration -ErrorAction SilentlyContinue |
            Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } |
            Select-Object -First 1
        if ($cfg) { $ip = @($cfg.IPv4Address)[0].IPAddress }
    } catch { }
    if (-not $ip) {
        try {
            $ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' } |
                Select-Object -First 1).IPAddress
        } catch { }
    }
    if (-not $ip) { $ip = '' }

    $boardVendor = ''
    $boardModel = ''
    try {
        $bb = Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue
        if ($bb) {
            if ($bb.Manufacturer) { $boardVendor = ([string]$bb.Manufacturer).Trim() }
            if ($bb.Product) { $boardModel = ([string]$bb.Product).Trim() }
        }
    } catch { }
    $biosVersion = ''
    try {
        $bios = Get-CimInstance Win32_BIOS -ErrorAction SilentlyContinue
        if ($bios -and $bios.SMBIOSBIOSVersion) { $biosVersion = ([string]$bios.SMBIOSBIOSVersion).Trim() }
    } catch { }

    $uptime = 0
    if ($os.LastBootUpTime) {
        $uptime = [int64]((Get-Date) - $os.LastBootUpTime).TotalSeconds
        if ($uptime -lt 0) { $uptime = 0 }
    }

    $deviceId = Get-DeviceId
    $timestamp = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    $scanMs = [int64]((Get-Date) - $scanStart).TotalMilliseconds

    $cpu = [ordered]@{
        model          = $cpuModel
        cores          = $logical
        threads        = $logical
    }
    if ($physical -gt 0) { $cpu.physical_cores = $physical }

    $payload = [ordered]@{
        device_id       = $deviceId
        hostname        = $env:COMPUTERNAME
        os              = $osName
        kernel          = $kernel
        arch            = $arch
        cpu             = $cpu
        memory_mib      = $memoryMib
        gpu             = $gpu
        disks           = $disks
        ipv4            = $ip
        uptime_seconds  = $uptime
        board           = [ordered]@{
            vendor       = $boardVendor
            model        = $boardModel
            bios_version = $biosVersion
        }
        agent           = "speclens-powershell/$AgentVersion"
        scan_duration_ms = $scanMs
        timestamp       = $timestamp
    }

    $json = $payload | ConvertTo-Json -Depth 6 -Compress

    # ------------------------------------------------------------ output
    Write-Section
    Write-Info 'Hostname'  $env:COMPUTERNAME
    Write-Info 'OS'        $osName
    Write-Info 'Kernel'    $kernel
    Write-Info 'CPU'       ("{0} ({1} threads{2})" -f $cpuModel, $logical, $(if ($physical -gt 0) { ", $physical cores" } else { '' }))
    Write-Info 'Memory'    ("{0:N1} GiB ({1} MiB)" -f ($memoryMib / 1024), $memoryMib)
    Write-Info 'GPU'       $(if ($gpu) { $gpu } else { 'not detected' })
    Write-Info 'Disks'     ("{0} physical device(s)" -f $disks.Count)
    Write-Info 'Network'   $(if ($ip) { $ip } else { 'no IPv4' })
    Write-Info 'Device ID' ($deviceId.Substring(0, [Math]::Min(24, $deviceId.Length)) + '...')
    Write-Host ('-' * 60) -ForegroundColor DarkGray
    Write-Host '  Privacy: no passwords, private files, serial numbers,' -ForegroundColor DarkGray
    Write-Host '  environment variables or command history are collected.' -ForegroundColor DarkGray
    Write-Host ''

    if ($DryRun) {
        Write-Host 'Dry run: the JSON below was NOT sent anywhere.' -ForegroundColor DarkGray
        Write-Output $json
        return
    }

    if (-not $ServerToken -or $ServerToken -eq '__SPECLENS_TOKEN__') {
        Write-Host 'SpecLens error: missing account token. Copy the install command from your SpecLens dashboard.' -ForegroundColor Red
        return
    }

    Write-Host "Sending report to $ServerUrl/api/report ..."
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        $headers = @{ Authorization = "Bearer $ServerToken" }
        $response = Invoke-RestMethod -Uri "$ServerUrl/api/report" -Method Post `
            -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 20
        Write-Host 'Report saved.' -ForegroundColor Green
        Write-Host "View device: $ServerUrl/device/$deviceId" -ForegroundColor Cyan
        Write-Host ''
        Write-Host 'Re-run this command any time to refresh the specs.' -ForegroundColor DarkGray
        if ($response -and $response.report_count) {
            Write-Host "Report count for this device: $($response.report_count)" -ForegroundColor DarkGray
        }
    } catch {
        Write-Host "SpecLens error: could not send report to $ServerUrl." -ForegroundColor Red
        Write-Host $_.Exception.Message -ForegroundColor Red
        Write-Host 'Check the URL, firewall rules and that the dashboard is running.' -ForegroundColor DarkGray
    }
}
