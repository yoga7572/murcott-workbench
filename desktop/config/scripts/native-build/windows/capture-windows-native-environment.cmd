@echo off
chcp 65001 >nul
call "%MURCOTT_WINDOWS_VSDEVCMD%" -no_logo -arch=%MURCOTT_WINDOWS_NATIVE_ARCH% -host_arch=%MURCOTT_WINDOWS_NATIVE_ARCH%
if errorlevel 1 exit /b 1
echo MURCOTT_WINDOWS_NATIVE_ENVIRONMENT
set
