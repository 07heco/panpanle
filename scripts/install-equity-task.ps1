param([string]$TaskName = 'PanPanLe-EquityRebuild', [string]$At = '15:10', [switch]$GenerateOnly, [switch]$RunNow, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if ($Uninstall) { schtasks /Delete /TN $TaskName /F 2>$null; exit 0 }
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { throw "计划任务已存在：$TaskName，请先卸载或更换 -TaskName" }
$Node = (Get-Command node.exe -ErrorAction Stop).Source
$TaskDir = Join-Path $Root '.task'
New-Item -ItemType Directory -Force -Path $TaskDir | Out-Null
$XmlPath = Join-Path $TaskDir 'equity-rebuild-task.xml'
$start = (Get-Date -Format yyyy-MM-dd) + 'T' + $At + ':00'
$script = Join-Path $Root 'scripts\equity-task.js'
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><CalendarTrigger><StartBoundary>$start</StartBoundary><Enabled>true</Enabled><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger><LogonTrigger><Enabled>true</Enabled><Delay>PT2M</Delay></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings><StartWhenAvailable>true</StartWhenAvailable><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><ExecutionTimeLimit>PT30M</ExecutionTimeLimit></Settings>
  <Actions Context="Author"><Exec><Command>$Node</Command><Arguments>"$script"</Arguments><WorkingDirectory>$Root</WorkingDirectory></Exec></Actions>
</Task>
"@
Set-Content -Path $XmlPath -Value $xml -Encoding Unicode
Write-Host "已生成：$XmlPath"
if (-not $GenerateOnly) {
  schtasks /Create /TN $TaskName /XML $XmlPath
  if ($RunNow) { Start-ScheduledTask -TaskName $TaskName }
}
