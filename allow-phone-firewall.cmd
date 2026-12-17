@echo off
setlocal
title Shake Rush - Allow phone access on LAN
net session >nul 2>nul
if errorlevel 1 (
  echo This helper needs Administrator rights.
  echo Right-click this file and choose "Run as administrator", then try again.
  pause
  exit /b 1
)
echo Adding Windows Firewall inbound rules for TCP 8080 and 8443 (Private and Domain networks only)...
netsh advfirewall firewall delete rule name="Shake Rush Demo 8080 (Private)" >nul 2>nul
netsh advfirewall firewall delete rule name="Shake Rush Demo 8443 (Private)" >nul 2>nul
netsh advfirewall firewall delete rule name="Shake Rush Demo 8080 (Domain)" >nul 2>nul
netsh advfirewall firewall delete rule name="Shake Rush Demo 8443 (Domain)" >nul 2>nul
netsh advfirewall firewall add rule name="Shake Rush Demo 8080 (Private)" dir=in action=allow protocol=TCP localport=8080 profile=private >nul
if errorlevel 1 goto :fail
netsh advfirewall firewall add rule name="Shake Rush Demo 8443 (Private)" dir=in action=allow protocol=TCP localport=8443 profile=private >nul
if errorlevel 1 goto :fail
netsh advfirewall firewall add rule name="Shake Rush Demo 8080 (Domain)" dir=in action=allow protocol=TCP localport=8080 profile=domain >nul
if errorlevel 1 goto :fail
netsh advfirewall firewall add rule name="Shake Rush Demo 8443 (Domain)" dir=in action=allow protocol=TCP localport=8443 profile=domain >nul
if errorlevel 1 goto :fail
echo Done. Inbound TCP 8080/8443 are now allowed on Private and Domain networks.
echo If Windows treats this Wi-Fi as a Public network, switch it to Private or allow Node.js when prompted.
pause
exit /b 0
:fail
echo Failed to add one or more firewall rules. You can still allow Node.js when Windows prompts on first start.
pause
exit /b 1
