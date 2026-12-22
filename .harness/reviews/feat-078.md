Reviewer: subagent

## Findings

- [fixed 75382c7] scripts/harness-upgrade.mjs:235 — A compact package.json with a UTF-8 BOM passes create-harness, but the raw JSON.parse here treats it as unreadable. With one custom test script, both --scripts-only runs exited successfully and reported no additions or backup. The identical file without the BOM ended with 48 commands. Handle the prefix when detecting missing names and editing the file at line 295, preserving it on write. Cover preview, apply and repeat with the prefix.
- [fixed 75382c7] scripts/harness-upgrade.mjs:738 — From the parent directory used by README.md:115–119, the preview prints an apply command pointing at scripts/harness-upgrade.mjs in that parent. That path did not exist in the reproduction. The restore hint at line 707 has the same problem. Derive both paths from the running framework checkout and test the printed commands from outside it.
