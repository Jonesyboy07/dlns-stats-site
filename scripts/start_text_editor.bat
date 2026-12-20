@echo off
setlocal
pushd "%~dp0..\tools\text-editor"
if not exist "node_modules\electron\package.json" (
  echo Text editor dependencies are missing.
  echo Run npm install in tools\text-editor first.
  pause
  popd
  exit /b 1
)
call npm start
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
popd
exit /b %RESULT%
