@echo off
REM -------------------------------------------------------------------------
REM  Rutba desktop - run the one shell as one consumer app.
REM
REM    run.bat <app>            that app against its rutba.io host (crm, books ...)
REM    run.bat <app> local      local mode: the app's dev server, pointed at this
REM                             shell's bridge, behind the bridge (pos, mail, studio)
REM
REM  The app keys are profiles.json's. Local mode starts the web app's dev
REM  server unless something already listens on its port; the consumer API
REM  (api/core on :4020) must be up: consumer\devkit\dev-start-core.bat.
REM -------------------------------------------------------------------------
setlocal

set "APP=%~1"
set "MODE=%~2"
if "%APP%"=="" (
    echo usage: run.bat ^<app^> [local]
    exit /b 1
)

set "HERE=%~dp0"
set "ROOT=%HERE%..\.."
set "CONSUMER=%ROOT%\..\consumer"

if not exist "%ROOT%\node_modules\electron\dist\electron.exe" (
    echo  Electron is not installed yet. Run native-build.bat at the repo root once, then retry.
    exit /b 1
)

if /i not "%MODE%"=="local" goto :shell

REM Local mode: the profile names the web app's workspace, dev port and bridge port.
for /f "usebackq tokens=1,2,3" %%a in (`node -e "const p=require('%HERE:\=/%profiles.json').apps.find(a=>a.key==='%APP%');if(!p||!p.local){process.exit(1)}console.log(p.workspace,p.local.devPort,p.local.bridgePort)"`) do (
    set "APP_DIR=%%a"
    set "APP_PORT=%%b"
    set "BRIDGE_PORT=%%c"
)
if "%APP_PORT%"=="" (
    echo  %APP% has no local mode in profiles.json.
    exit /b 1
)
REM The web app's server reads the bridge's origin at runtime (RUTBA_API_ORIGIN,
REM consumer api-url-resolver.js); the page gets the same origin from the
REM shell's preload, so both render the same image addresses. next/image would
REM refuse a 127.0.0.1 image host, hence RUTBA_IMAGES_UNOPTIMIZED, as the
REM production image already sets. NEXT_PUBLIC_API_URL is for a consumer
REM checkout older than the runtime origin.
set "BRIDGE_ORIGIN=http://127.0.0.1:%BRIDGE_PORT%"
set "BRIDGE_API=%BRIDGE_ORIGIN%/api"
netstat -ano | findstr ":%APP_PORT% " | findstr LISTENING >nul 2>&1
if %errorlevel%==0 (
    echo  web app already listening on :%APP_PORT% - reusing it
) else (
    echo  starting %APP_DIR% on :%APP_PORT%, its API the bridge %BRIDGE_API% ...
    start "%APP% web" /min cmd /c "cd /d "%CONSUMER%" && set RUTBA_API_ORIGIN=%BRIDGE_ORIGIN%&& set RUTBA_IMAGES_UNOPTIMIZED=1&& set NEXT_PUBLIC_API_URL=%BRIDGE_API%&& npm run start --prefix %APP_DIR%"
)
cd /d "%HERE%"
"%ROOT%\node_modules\.bin\electron.cmd" . --app=%APP% --local
exit /b %errorlevel%

:shell
cd /d "%HERE%"
"%ROOT%\node_modules\.bin\electron.cmd" . --app=%APP%
exit /b %errorlevel%
