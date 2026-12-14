param(
  [Parameter(Mandatory)][ValidateSet("install", "uninstall", "status")][string]$Action,
  [Parameter(Mandatory)][string]$Distro,
  [Parameter(Mandatory)][string]$LinuxUser,
  [Parameter(Mandatory)][string]$Launcher
)
$ErrorActionPreference = 'Stop'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
foreach ($value in @($Distro, $LinuxUser, $Launcher)) {
  if ($value -match '["\r\n\\]') { throw 'Unsupported character in service task argument.' }
}
$name = "Shepherd - $Distro - $LinuxUser"
$oldName = "Shepherd worker - $Distro - $LinuxUser"
if (Get-ScheduledTask -TaskName $oldName -ErrorAction SilentlyContinue) { $name = $oldName }
$arguments = '--distribution "{0}" --user "{1}" --exec /bin/bash "{2}"' -f $Distro, $LinuxUser, $Launcher
$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing) {
  $oldLauncher = $Launcher -replace '/service/run.sh$', '/worker/run.sh'
  $expected = '--distribution "{0}" --user "{1}" --exec /bin/bash "{2}"' -f $Distro, $LinuxUser, $oldLauncher
  if ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Execute -ne "$env:SystemRoot\System32\wsl.exe" -or
      $existing.Actions[0].Arguments -notin @($arguments, $expected)) {
    throw 'The existing scheduled task belongs to another launcher. No changes made.'
  }
}
if ($Action -eq 'status') {
  $task = Get-ScheduledTask -TaskName $name
  $task | Select-Object TaskName, State
  if ($task.State -ne 'Running') { exit 1 }
  exit 0
}
if ($Action -eq 'uninstall') {
  Stop-ScheduledTask -TaskName $name
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  exit 0
}
$start = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wsl.exe" -Argument $arguments
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $start -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
