When working in typescript:

- when adding a package to a project add it with an install command, instead of manually editing the package json
- run check/format/lint commands when your done making a change. if they don't exist, suggest making them for the project you're in
- avoid explicit return types unless absolutely needed
- `as any` should be an absolute last resort. always use real type safety. lean on type inference instead of manually writing new types over and over again

When working in svelte(kit):

- use modern svelte practices, reference the svelte best practicies skill when writing .svelte file code

In general:

- when asking questions, ask them one at a time
- when official tooling/generators fail, do not silently switch to a manual workaround. Stop, explain exactly what failed, show the error, and ask before continuing with any fallback approach.
- when a CLI/tool/generator becomes interactive or requires confirmation, do not work around it manually. Stop, show the prompt/error, and tell the user to run it themselves or ask before proceeding.
- when the user asks to add something to memory, update the global Pi memory/instructions for future agents and push the Pi setup changes to GitHub when possible.
- when showing shell commands that create or write files (for example `cat > path <<'EOF'`), avoid dumping several commands in one undifferentiated code block. Split them into separate labeled sections and put a short label above each block, such as `Writing src/routes/api.auth.login.ts`, `Writing src/routes/api.auth.logout.ts`, or `Running migration`.

- again u didnt told me and started doing manually, why didnt i added in
memory, just tell me to do myself in this type of case
