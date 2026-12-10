# Live checks against a running DOSS

Start DOSS (`pnpm doss`, port 4112), then from `dextr-agents/`:

    node --env-file=.env --import tsx scripts/live-check/doss-stream.mts <thread> "<owner message>"   # streams, waits for background subagents
    node --env-file=.env --import tsx scripts/live-check/doss-say-iso.mts <thread> "<owner message>"  # one generate call

Use a fresh thread per check. Back up `hotels/resnexus-19175` first and restore it afterwards. Never approve code or phone syncs on the owner's behalf. Run output is saved in `scripts/live-check/runs/` (git-ignored).
