#!/bin/sh
set -eu

command=${1:-start}
if [ "$#" -gt 0 ]; then
	shift
fi

case "$command" in
	start) entrypoint=supervisor ;;
	start:http) entrypoint=http ;;
	start:worker) entrypoint=worker ;;
	check:connect) entrypoint=check-connect ;;
	cli|migrate|check-migrations|check-schema|check-queue-handoff) entrypoint=$command ;;
	*) echo "Unknown backend-next command: $command" >&2; exit 64 ;;
esac

exec node "/misskey/packages/backend-next/built/entrypoints/$entrypoint.js" "$@"
