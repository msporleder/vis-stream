#!/bin/sh
# usage: git2csv.sh [repo] > log.psv   (time|actor|action|path)
git -C "${1:-.}" log --reverse --no-renames --name-status --pretty=format:'@%at|%an' |
awk -F'\t' '/^@/ { h = substr($0, 2); next } NF == 2 { print h "|" $1 "|" $2 }'
