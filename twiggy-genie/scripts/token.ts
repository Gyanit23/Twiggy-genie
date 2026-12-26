// Prints a test token from a running server.
// Usage: npm run token -- --diet veg --allergens peanut,dairy --city Pune --budget 500 [--url http://localhost:3000]
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const url = arg("url", "http://localhost:3000");
const res = await fetch(`${url}/api/eval/token`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    diet: arg("diet", "veg"),
    allergens: arg("allergens", "").split(",").filter(Boolean),
    city: arg("city", "Bengaluru"),
    budget: Number(arg("budget", "500")),
  }),
}).catch(() => {
  console.error(`Cannot reach ${url}. Start the server first with: npm start`);
  process.exit(1);
});
console.log(await res.text());
