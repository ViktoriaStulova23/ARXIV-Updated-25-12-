@echo off
cd /d "%~dp0"
where node >nul 2>nul || (
  echo Install Node.js 22 LTS, then run this file again.
  pause
  exit /b 1
)
if not exist node_modules\fastify\package.json (
  echo Installing project dependencies...
  call npm ci
  if errorlevel 1 (
    echo Dependency installation failed.
    pause
    exit /b 1
  )
)
echo Starting production build at http://localhost:3000
echo If port 3000 is busy, stop the old server or run set PORT=3001.
call npm start
pause
