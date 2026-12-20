@echo off
echo no| call "%ANDROID_HOME%\cmdline-tools\latest\bin\avdmanager.bat" create avd --force --name EarlyReading_API35 --package "system-images;android-35;aosp_atd;x86_64" --device pixel_5
