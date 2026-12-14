param(
  [Parameter(Mandatory)][ValidateSet("install", "uninstall")][string]$Action,
  [Parameter(Mandatory)][string]$Distro,
  [Parameter(Mandatory)][string]$LinuxUser,
  [Parameter(Mandatory)][string]$Launcher
)
$ErrorActionPreference = 'Stop'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$name = "Shepherd worker - $Distro - $LinuxUser"
if ($Action -eq 'uninstall') {
  Stop-ScheduledTask -TaskName $name
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  exit 0
}
foreach ($value in @($Distro, $LinuxUser, $Launcher)) {
  if ($value -match '["\r\n\\]') { throw 'Unsupported character in worker task argument.' }
}
$arguments = '--distribution "{0}" --user "{1}" --exec /bin/bash "{2}"' -f $Distro, $LinuxUser, $Launcher
$start = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wsl.exe" -Argument $arguments
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $start -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
