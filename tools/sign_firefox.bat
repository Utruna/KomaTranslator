@echo off
rem Signe l'extension pour Firefox en mode "non listé" (n'apparaît PAS sur le store Mozilla).
rem Le .xpi signé obtenu dans dist\ s'installe d'un clic dans n'importe quel Firefox.
rem
rem Une seule fois : créer un compte sur https://addons.mozilla.org puis générer des identifiants API ici :
rem   https://addons.mozilla.org/developers/addon/api/key/
rem et les renseigner ci-dessous (ou en variables d'environnement AMO_KEY / AMO_SECRET).
rem
rem Avant chaque nouvelle version : augmenter "version" dans extension\manifest.json (Mozilla refuse 2 fois la même).
rem Si Mozilla tarde à approuver : download_firefox.bat récupère le .xpi plus tard, sans renvoyer de version.
cd /d "%~dp0.."
if "%AMO_KEY%"=="" set /p AMO_KEY=Identifiant JWT (user:xxxx:xxx) :
if "%AMO_SECRET%"=="" set /p AMO_SECRET=Secret JWT :
for /f "delims=" %%v in ('node -p "require('./extension/manifest.json').version"') do set VER=%%v
echo Version envoyee : %VER%
call npx --yes web-ext@10 sign --channel=unlisted --source-dir=extension --artifacts-dir=dist ^
  --ignore-files "fonts/font.*" --approval-timeout=3600000 --api-key=%AMO_KEY% --api-secret=%AMO_SECRET%
rem On vérifie le fichier lui-même: le code de retour de web-ext n'est pas fiable (plantage de Node à la sortie sous Windows).
if not exist "dist\*-%VER%.xpi" goto echec
echo.
echo OK : le .xpi signe %VER% est dans le dossier dist\ : envoie-le a tes amis (glisser-deposer dans Firefox).
pause
exit /b 0

:echec
echo.
echo Pas de .xpi %VER% telecharge. Lis le message d'erreur ci-dessus.
echo  - "Unknown JWT iss" : l'identifiant JWT (user:...) est faux ou a ete regenere.
echo  - "Version already exists" : augmente "version" dans extension\manifest.json.
echo  - "timeout exceeded", "already been submitted", "fetch failed" : la version est
echo    peut-etre deja chez Mozilla, en attente. Ne change pas de version : relance plus
echo    tard tools\download_firefox.bat pour recuperer le .xpi une fois approuve.
echo.
echo Etat actuel des versions chez Mozilla :
node tools\amo_download.mjs %AMO_KEY% %AMO_SECRET%
pause
exit /b 1
