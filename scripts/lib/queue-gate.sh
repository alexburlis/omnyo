#!/bin/sh
read -r go <&3 && [ "$go" = run ] || exit 125
exec 3<&-
exec "$@"
