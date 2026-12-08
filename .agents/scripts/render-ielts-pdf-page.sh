#!/usr/bin/env bash
set -euo pipefail

input_pdf="$1"
page_number="$2"
output_prefix="$3"

pdftoppm -f "$page_number" -l "$page_number" -png -r 120 -singlefile "$input_pdf" "$output_prefix"
