@echo off
rem ReseArch Tools: avvio del gestore. Al primo avvio scarica un Python portable nella cartella "python"
rem (nessuna installazione nel sistema, nessuna modifica al registro di Windows).
setlocal
cd /d "%~dp0"
if not exist "python\pythonw.exe" (
  echo ReseArch Tools - primo avvio: preparo Python portable, ci vuole qualche minuto...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0prepara_python.ps1"
  if errorlevel 1 (
    echo.
    echo Preparazione non riuscita: vedi i messaggi qui sopra.
    pause
    exit /b 1
  )
)
start "" "%~dp0python\pythonw.exe" "%~dp0gestore.py"
