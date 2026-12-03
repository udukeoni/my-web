<#
.SYNOPSIS
    D1 일일 백업 및 로컬 동기화 스크립트(sync-d1.ps1)를 Windows 작업 스케줄러에 등록합니다.
.EXAMPLE
    .\register-d1-sync-task.ps1
    .\register-d1-sync-task.ps1 -Time "04:00"
    .\register-d1-sync-task.ps1 -Time "09:30"
#>

[CmdletBinding()]
param(
    [string]$TaskName = "MyWeb-D1-Daily-Sync",
    [string]$Time = "23:30",
    [string]$ProjectDir = "D:\my-web",
    [string]$ScriptPath = "D:\my-web\scripts\sync-d1.ps1"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $ScriptPath)) {
    throw "동기화 스크립트를 찾을 수 없습니다: $ScriptPath"
}

$currentUser = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ScriptPath`"" `
    -WorkingDirectory $ProjectDir

$trigger = New-ScheduledTaskTrigger -Daily -At $Time

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) `
    -MultipleInstances IgnoreNew

$principal = New-ScheduledTaskPrincipal `
    -UserId $currentUser `
    -LogonType Interactive `
    -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description "Cloudflare D1(portfolio-db) 원격 백업 및 D:\my-web 로컬 DB 일일 자동 동기화" `
    -Force | Out-Null

$registered = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName

Write-Host "작업 스케줄러 등록 완료:"
Write-Host "  - 작업명     : $($registered.TaskName)"
Write-Host "  - 실행 계정  : $currentUser"
Write-Host "  - 실행 시각  : 매일 $Time (PC 꺼져 있었을 경우 부팅 시 자동 실행)"
Write-Host "  - 상태       : $($registered.State)"
Write-Host "  - 다음 실행  : $($info.NextRunTime)"
