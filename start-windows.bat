@echo off
rem Double-click this file to run the NOCTRA site on this computer.
title NOCTRA local site
cd /d "%~dp0"

if not exist package.json goto notunzipped
if not exist dev.mjs goto notunzipped

where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "process.exit(+process.versions.node.split('.')[0] >= 22 ? 0 : 1)"
if errorlevel 1 goto oldnode

if exist node_modules\@libsql\client goto run
echo First time: getting the site ready. This needs internet and can take a few minutes...
call npm ci
if errorlevel 1 goto failed

:run
set NOCTRA_OPEN=1
node dev.mjs
goto failed

:notunzipped
echo The site's files aren't next to this one.
echo Right-click the zip file, choose "Extract All", then open the new folder and double-click start-windows there.
goto end

:nonode
echo Node.js isn't installed, or this computer hasn't noticed it yet.
echo Install Node.js 22 from https://nodejs.org, restart the computer, then double-click start-windows again.
goto end

:oldnode
echo Your Node.js is too old. Install Node.js 22 from https://nodejs.org, then double-click start-windows again.
goto end

:failed
echo.
echo The site has stopped. If you didn't stop it yourself, take a screenshot of this window.

:end
echo.
pause
