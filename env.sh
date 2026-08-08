#!/bin/sh
# Source this to put the toolchain on PATH for ad-hoc adb/maestro/emulator use.
export JAVA_HOME="/Users/maybebest/.openclaw/toolchains/jdk-17.0.19+10/Contents/Home"
export ANDROID_HOME="/Users/maybebest/Library/Android/sdk"
export ANDROID_SDK_ROOT="/Users/maybebest/Library/Android/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:/Users/maybebest/.maestro/bin:$PATH"
