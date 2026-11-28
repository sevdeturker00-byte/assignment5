// Fatıma Sevde Türker, 2024502066
// Bonus 13: Small client script demonstrating two live tabs/WebSockets syncing in real time.
const baseUrl = Deno.env.get("API_URL") ?? "http://localhost:8000";
const wsUrl = baseUrl.replace(/^http/, "ws");
const email = `wsdemo_${Date.now()}@example.com`;
const password = "password123";

await fetch(`${baseUrl}/auth/register`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email, password }),
});
const loginRes = await fetch(`${baseUrl}/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email, password }),
});
const { token } = await loginRes.json();

const tab1 = new WebSocket(`${wsUrl}/ws?token=${token}`);
const tab2 = new WebSocket(`${wsUrl}/ws?token=${token}`);

await Promise.all([
  new Promise<void>((resolve) => (tab1.onopen = () => resolve())),
  new Promise<void>((resolve) => (tab2.onopen = () => resolve())),
]);
console.log("Both Tab 1 and Tab 2 connected to /ws");

const received: string[] = [];
const waitTwo = new Promise<void>((resolve) => {
  const onMsg = (label: string) => (ev: MessageEvent) => {
    const line = `[${label}] received ${ev.data}`;
    console.log(line);
    received.push(line);
    if (received.length === 2) resolve();
  };
  tab1.onmessage = onMsg("Tab 1");
  tab2.onmessage = onMsg("Tab 2");
});

const created = await fetch(`${baseUrl}/api/tasks`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
  },
  body: JSON.stringify({ title: "Realtime demo task", priority: "high" }),
}).then((r) => r.json());
console.log("Created task via REST:", created.id);

await waitTwo;
tab1.close();
tab2.close();
