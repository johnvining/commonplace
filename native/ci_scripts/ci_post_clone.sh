#!/bin/sh
set -e
cd "$CI_PRIMARY_REPOSITORY_PATH/native/Assets.xcassets"
base64 -D -i AppIcon.appiconset/AppIcon.png.b64 -o AppIcon.appiconset/AppIcon-1024.png
base64 -D -i ReaderAppIcon.appiconset/AppIcon.png.b64 -o ReaderAppIcon.appiconset/AppIcon-1024.png
base64 -D -i AppIcon.appiconset/AppIcon-dark.png.b64 -o AppIcon.appiconset/AppIcon-1024-dark.png
base64 -D -i ReaderAppIcon.appiconset/AppIcon-dark.png.b64 -o ReaderAppIcon.appiconset/AppIcon-1024-dark.png
base64 -D -i TimerAppIcon.appiconset/AppIcon.png.b64 -o TimerAppIcon.appiconset/AppIcon-1024.png
base64 -D -i TimerAppIcon.appiconset/AppIcon-dark.png.b64 -o TimerAppIcon.appiconset/AppIcon-1024-dark.png
cd AppIcon.appiconset
for s in 16 32 64 128 256 512; do sips -z $s $s AppIcon-1024.png --out tmp$s.png >/dev/null; done
cp tmp16.png icon_16x16.png; cp tmp32.png icon_16x16@2x.png; cp tmp32.png icon_32x32.png; cp tmp64.png icon_32x32@2x.png
cp tmp128.png icon_128x128.png; cp tmp256.png icon_128x128@2x.png; cp tmp256.png icon_256x256.png; cp tmp512.png icon_256x256@2x.png
cp tmp512.png icon_512x512.png; cp AppIcon-1024.png icon_512x512@2x.png
cd ../ReaderAppIcon.appiconset
for s in 16 32 64 128 256 512; do sips -z $s $s AppIcon-1024.png --out tmp$s.png >/dev/null; done
cp tmp16.png icon_16x16.png; cp tmp32.png icon_16x16@2x.png; cp tmp32.png icon_32x32.png; cp tmp64.png icon_32x32@2x.png
cp tmp128.png icon_128x128.png; cp tmp256.png icon_128x128@2x.png; cp tmp256.png icon_256x256.png; cp tmp512.png icon_256x256@2x.png
cp tmp512.png icon_512x512.png; cp AppIcon-1024.png icon_512x512@2x.png
cd ../TimerAppIcon.appiconset
for s in 16 32 64 128 256 512; do sips -z $s $s AppIcon-1024.png --out tmp$s.png >/dev/null; done
cp tmp16.png icon_16x16.png; cp tmp32.png icon_16x16@2x.png; cp tmp32.png icon_32x32.png; cp tmp64.png icon_32x32@2x.png
cp tmp128.png icon_128x128.png; cp tmp256.png icon_128x128@2x.png; cp tmp256.png icon_256x256.png; cp tmp512.png icon_256x256@2x.png
cp tmp512.png icon_512x512.png; cp AppIcon-1024.png icon_512x512@2x.png
