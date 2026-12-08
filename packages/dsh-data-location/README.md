# dsh-data-location

English | [中文](README.zh.md)

## What it does

Move the Desktop data directory with rollback.

## Install

Open it in DeepSeek Harness Community Desktop, where it is built in.

## Config

Select an empty directory, run preflight and confirm the restart.

## Security model

Desktop verifies the copied files before selecting the new directory. On restart it checks the session catalog with the original Runtime profile and confirms the selection before opening the workspace. If verification fails, Desktop restores the previous selection and restarts. The source directory is retained for recovery.

## Known limitations

An explicit DSH_HOME sets the directory to read-only in settings.

SQLite session storage can be bound to its original database path. A file-copy move that breaks this binding returns to the original directory.
