@echo off
setlocal
pushd "%~dp0" || exit /b 1
call bun run storybook %*
set "code=%errorlevel%"
popd
if not "%code%"=="0" pause
exit /b %code%
