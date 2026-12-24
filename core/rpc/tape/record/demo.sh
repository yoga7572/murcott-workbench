#!/bin/bash
# usage: demo.sh   Creates the throwaway demo repository: a few commits, two worktrees, one uncommitted change.
T="$(cd "$(dirname "$0")" && pwd -P)"; C="$(cd "$T/../../../.." && pwd -P)"; R="$C/tape-run"; D="$R/demo"; REPO="$D/shop"
[ -d "$REPO/.git" ] && exit 0
mkdir -p "$REPO/src" "$REPO/docs" "$R/home"
export HOME="$R/home" GIT_AUTHOR_NAME=demo GIT_COMMITTER_NAME=demo GIT_AUTHOR_EMAIL=demo@example.invalid GIT_COMMITTER_EMAIL=demo@example.invalid
g(){ git -c core.hooksPath=/dev/null -C "$REPO" "$@"; }
g init -q -b main
printf '[user]\n\tname = demo\n\temail = demo@example.invalid\n' > "$R/home/.gitconfig"
printf '# Demo shop\n\nA tiny project used as sample data.\n\n- add items to a cart\n- compute the total\n' > "$REPO/README.md"
printf 'export const sum = (list) => list.reduce((a, b) => a + b, 0)\n' > "$REPO/src/sum.mjs"
g add .; g commit -qm 'chore: start the demo shop'
printf "import { sum } from './sum.mjs'\n\nexport function total(cart) {\n  return sum(cart.map((item) => item.price * item.count))\n}\n" > "$REPO/src/cart.mjs"
g add .; g commit -qm 'feat: compute the cart total'
printf "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { total } from '../src/cart.mjs'\n\ntest('totals a cart', () => assert.equal(total([{ price: 3, count: 2 }]), 6))\n" > "$REPO/docs/cart.test.mjs"
g add .; g commit -qm 'test: cover the cart total'
g worktree add -q -b feature/discount "$D/shop-discount"
printf "export const discount = (amount, rate) => amount * (1 - rate)\n" > "$D/shop-discount/src/discount.mjs"
git -c core.hooksPath=/dev/null -C "$D/shop-discount" add .
git -c core.hooksPath=/dev/null -C "$D/shop-discount" commit -qm 'feat: add a discount helper'
# the one uncommitted change
printf "import { sum } from './sum.mjs'\n\nexport function total(cart) {\n  if (!cart.length) return 0\n  return sum(cart.map((item) => item.price * item.count))\n}\n" > "$REPO/src/cart.mjs"
