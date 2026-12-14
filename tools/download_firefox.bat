@echo off
rem Affiche l'etat des versions envoyees a Mozilla et telecharge dans dist\ les .xpi deja signes.
rem A utiliser quand sign_firefox.bat s'est arrete avant l'approbation (delai depasse, coupure reseau...).
cd /d "%~dp0.."
if "%AMO_KEY%"=="" set /p AMO_KEY=Identifiant JWT (user:xxxx:xxx) :
if "%AMO_SECRET%"=="" set /p AMO_SECRET=Secret JWT :
node tools\amo_download.mjs %AMO_KEY% %AMO_SECRET%
pause
