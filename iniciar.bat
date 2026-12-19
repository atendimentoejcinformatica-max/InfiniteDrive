@echo off
chcp 65001 >nul
title InfiniteDrive - Nuvem no Telegram
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [ERRO] Node.js nao encontrado.
  echo  Instale a versao LTS em https://nodejs.org e rode este arquivo de novo.
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Instalando dependencias pela primeira vez...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

start "" http://127.0.0.1:3000
node server.js
pause
