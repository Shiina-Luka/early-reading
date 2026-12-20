@echo off
echo no| call "%ANDROID_HOME%\cmdline-tools\latest\bin\avdmanager.bat" create avd --force --name EarlyReading_API30 --package "system-images;android-30;default;x86_64" --device pixel_2
