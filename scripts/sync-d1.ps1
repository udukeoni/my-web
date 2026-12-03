<#
.SYNOPSIS
    Cloudflare D1 원격 DB(portfolio-db)를 로컬 개발 환경(D:\my-web)에 백업 및 동기화합니다.
.DESCRIPTION
    1. D:\my-web\backups\d1 폴더 생성/확인
    2. npx wrangler d1 export --remote 로 원격 덤프 SQL 생성
    3. 기존 로컬 D1(--local)의 모든 사용자 테이블/뷰 안전 초기화 (PRAGMA foreign_keys = OFF)
    4. npx wrangler d1 execute --local --file=... 표준 방식으로 로컬 단일 SQLite에 반영
    5. 14일 경과한 오래된 .sql 백업 파일 자동 삭제
    6. 실행 결과를 D:\my-web\backups\d1\sync.log에 누적 기록
#>

[CmdletBinding()]
param(
    [string]$ProjectDir = "D:\my-web",
    [string]$DbName = "portfolio-db",
    [int]$RetentionDays = 14
)

# UTF-8 인코딩 설정 (한글 로그/출력 깨짐 방지)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

# 작업 스케줄러 환경에서 Node.js 경로 보장
if ($env:PATH -notlike "*C:\Program Files\nodejs*") {
    $env:PATH = "C:\Program Files\nodejs;$env:PATH"
}

$BackupDir = Join-Path $ProjectDir "backups\d1"
$LogFile   = Join-Path $BackupDir "sync.log"

# 1. 백업 폴더 확인 및 생성
if (-not (Test-Path -LiteralPath $BackupDir)) {
    New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

function Write-SyncLog {
    param(
        [string]$Message,
        [ValidateSet("INFO", "WARN", "ERROR")]
        [string]$Level = "INFO"
    )
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] [$Level] $Message"
    Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
    Write-Host $line
}

$timestamp = Get-Date -Format "yyyy-MM-dd_HH-mm"
$dumpFileName = "${DbName}_${timestamp}.sql"
$dumpFilePath = Join-Path $BackupDir $dumpFileName
$tempResetSql = Join-Path $BackupDir "_tmp_reset_local_${timestamp}.sql"

Write-SyncLog "===== D1 백업 및 로컬 동기화 시작 (DB: $DbName) ====="

Push-Location -LiteralPath $ProjectDir
try {
    # PowerShell 5.1에서 네이티브 명령(wrangler)의 stderr 출력이 예외로 중단되지 않도록 Continue 유지 후 $LASTEXITCODE로 검증
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"

    # 2. 원격 D1 덤프 생성
    Write-SyncLog "원격 D1 덤프 생성 중: $dumpFilePath"
    $exportOutput = & npx.cmd --yes wrangler d1 export $DbName --remote --output="$dumpFilePath" 2>&1
    $exportExit = $LASTEXITCODE

    if ($exportExit -ne 0) {
        $errText = ($exportOutput | Out-String).Trim()
        throw "원격 D1 export 실패 (ExitCode: $exportExit). 상세: $errText"
    }

    if (-not (Test-Path -LiteralPath $dumpFilePath) -or (Get-Item -LiteralPath $dumpFilePath).Length -eq 0) {
        throw "원격 D1 덤프 파일이 생성되지 않았거나 크기가 0바이트입니다: $dumpFilePath"
    }

    $dumpSizeKB = [math]::Round((Get-Item -LiteralPath $dumpFilePath).Length / 1KB, 2)
    Write-SyncLog "원격 D1 덤프 완료: $dumpFileName (${dumpSizeKB} KB)"

    # 3. 로컬 D1 기존 테이블 및 뷰 안전 초기화 (PRAGMA foreign_keys = OFF)
    Write-SyncLog "로컬 D1 기존 스키마(테이블/뷰) 조회 중..."
    $listQuery = "SELECT type, name FROM sqlite_master WHERE type IN ('view', 'table') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%';"
    $listStdout = & npx.cmd --yes wrangler d1 execute $DbName --local --command="$listQuery" --json 2>$null
    $listExit = $LASTEXITCODE

    if ($listExit -ne 0) {
        throw "로컬 D1 스키마 조회 실패 (ExitCode: $listExit)"
    }

    $rawJson = ($listStdout | Out-String).Trim()
    # JSON 배열 시작('[') 이전의 불필요한 출력 제거
    $jsonStart = $rawJson.IndexOf('[')
    if ($jsonStart -gt 0) {
        $rawJson = $rawJson.Substring($jsonStart)
    }

    $parsed = $rawJson | ConvertFrom-Json
    $objects = @()
    if ($parsed -and $parsed[0] -and $parsed[0].results) {
        $objects = @($parsed[0].results)
    }

    if ($objects.Count -gt 0) {
        $dropLines = New-Object System.Collections.Generic.List[string]
        $dropLines.Add("PRAGMA foreign_keys = OFF;")
        $dropLines.Add("PRAGMA defer_foreign_keys = ON;")

        # 뷰 먼저 삭제 후 테이블 삭제
        foreach ($obj in ($objects | Where-Object { $_.type -eq 'view' })) {
            $safeName = $obj.name -replace '"', '""'
            $dropLines.Add("DROP VIEW IF EXISTS `"$safeName`";")
        }
        foreach ($obj in ($objects | Where-Object { $_.type -eq 'table' })) {
            $safeName = $obj.name -replace '"', '""'
            $dropLines.Add("DROP TABLE IF EXISTS `"$safeName`";")
        }

        # UTF-8 (BOM 없음)으로 임시 초기화 SQL 작성
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllLines($tempResetSql, $dropLines, $utf8NoBom)

        Write-SyncLog "로컬 D1 기존 객체 $($objects.Count)개 초기화 실행 중..."
        $resetOutput = & npx.cmd --yes wrangler d1 execute $DbName --local --file="$tempResetSql" 2>&1
        $resetExit = $LASTEXITCODE

        if ($resetExit -ne 0) {
            $errText = ($resetOutput | Out-String).Trim()
            throw "로컬 D1 초기화 실패 (ExitCode: $resetExit). 상세: $errText"
        }
        Write-SyncLog "로컬 D1 기존 객체 초기화 완료."
    } else {
        Write-SyncLog "로컬 D1에 초기화할 기존 테이블/뷰가 없습니다."
    }

    # 4. 로컬 D1에 최신 원격 덤프 반영 (표준 --local --file 방식)
    Write-SyncLog "로컬 D1에 덤프 반영 중: $dumpFileName"
    $importOutput = & npx.cmd --yes wrangler d1 execute $DbName --local --file="$dumpFilePath" 2>&1
    $importExit = $LASTEXITCODE

    if ($importExit -ne 0) {
        $errText = ($importOutput | Out-String).Trim()
        throw "로컬 D1 덤프 반영 실패 (ExitCode: $importExit). 상세: $errText"
    }
    Write-SyncLog "로컬 D1 덤프 반영 성공."

    # 5. 생성일 기준 14일 경과한 오래된 .sql 백업 파일 자동 삭제
    $cutoffDate = (Get-Date).AddDays(-$RetentionDays)
    $oldFiles = Get-ChildItem -LiteralPath $BackupDir -Filter "*.sql" -File |
        Where-Object { $_.Name -notlike "_tmp_*" -and $_.CreationTime -lt $cutoffDate }

    if ($oldFiles) {
        foreach ($file in $oldFiles) {
            Remove-Item -LiteralPath $file.FullName -Force
            Write-SyncLog "오래된 백업 삭제 ($RetentionDays일 경과): $($file.Name)"
        }
    } else {
        Write-SyncLog "삭제할 오래된 백업 파일 없음 (보관 기준: ${RetentionDays}일)."
    }

    $ErrorActionPreference = $prevEap
    Write-SyncLog "===== D1 백업 및 로컬 동기화 완료 (성공) ====="
    exit 0
}
catch {
    Write-SyncLog "동기화 실패: $($_.Exception.Message)" -Level "ERROR"
    Write-SyncLog "===== D1 백업 및 로컬 동기화 종료 (실패) =====" -Level "ERROR"
    exit 1
}
finally {
    # 임시 초기화 SQL 파일 정리
    if (Test-Path -LiteralPath $tempResetSql) {
        Remove-Item -LiteralPath $tempResetSql -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}
