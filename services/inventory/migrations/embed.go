// Package migrations embebe los ficheros SQL de golang-migrate en el binario.
package migrations

import "embed"

//go:embed *.sql
var FS embed.FS
