// No shells or dynamic commands. Run in a private, user-selected directory.
process.umask(0o077);

let Refusal;
try {
  const { run } = await import('./lib/store.mjs');
  const input = await import('./lib/artifact.mjs');
  Refusal = input.Refusal;
  const result = await run(process.argv.slice(2), async () => {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      input.check(size <= 8192, 'invalid-size');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  });
  if (result.status === 'unresolved' || result.status === 'refused') process.exitCode = 2;
  console.log(JSON.stringify({ ...result, activated: false }, null, 2));
} catch (error) {
  const code = Refusal && error instanceof Refusal ? error.message : 'verification-failed';
  console.log(JSON.stringify({ status: 'refused', code, activated: false }));
  process.exitCode = 2;
}
