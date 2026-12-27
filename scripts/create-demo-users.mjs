// Creates the demo users of the README on a running server: one for each role. Existing ones stay as
// they are, so it can run again. Their passwords are public on purpose.
// Usage: npm run create-demo-users -- <URL>. Needs ADMIN_EMAIL and ADMIN_PASSWORD of a real admin.
const PASSWORD = 'tomato-demo-2026';
const PLACE = { lat: 28.6139, lng: 77.209 };
const MENU = [
  { name: 'Masala Dosa', price: 99 },
  { name: 'Veg Biryani', price: 179 },
  { name: 'Paneer Tikka', price: 229 },
  { name: 'Butter Chicken', price: 299 },
  { name: 'Chicken Biryani', price: 349 },
];
const USERS = [
  { role: 'admin', name: 'Demo Admin' },
  { role: 'customer', name: 'Demo Customer' },
  { role: 'restaurant', name: 'Demo Owner', restaurant: { name: 'Demo Kitchen', ...PLACE } },
  { role: 'rider', name: 'Demo Rider', rider: { capacity: 2 } },
];

const emailOf = (role) => `demo-${role}@example.com`;

const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
const url = URL.canParse(process.argv[2] ?? '') ? new URL(process.argv[2]).origin : undefined;
if (!url || !ADMIN_EMAIL || !ADMIN_PASSWORD) {
  console.error(
    'Usage: npm run create-demo-users -- <URL>, with ADMIN_EMAIL and ADMIN_PASSWORD set',
  );
  process.exit(1);
}

/** Returns the JSON of the answer. Any status that is not in the list is an error. */
async function send(path, { token, json, expected }) {
  const response = await fetch(url + path, {
    method: json ? 'POST' : 'GET',
    headers: {
      ...(json && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: json && JSON.stringify(json),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json();
  if (!expected.includes(response.status)) {
    throw new Error(`${path}: ${response.status} ${body?.error?.message ?? ''}`);
  }
  return { status: response.status, body };
}

const login = async (email, password) =>
  (await send('/api/auth/login', { json: { email, password }, expected: [200] })).body;

try {
  const { token } = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  for (const user of USERS) {
    const email = emailOf(user.role);
    const json = { ...user, email, password: PASSWORD };
    const { status } = await send('/api/admin/users', { token, json, expected: [201, 409] });
    // Also proves that the login in the README works.
    await login(email, PASSWORD);
    console.log(`${status === 201 ? 'created' : 'exists '} ${email}`);
  }

  const owner = await login(emailOf('restaurant'), PASSWORD);
  const restaurant = `/api/restaurants/${owner.user.restaurant_id}`;
  const { body } = await send(`${restaurant}/menu`, { token: owner.token, expected: [200] });
  const names = new Set(body.items.map(({ name }) => name));
  for (const item of MENU.filter(({ name }) => !names.has(name))) {
    await send(`${restaurant}/menu-items`, { token: owner.token, json: item, expected: [201] });
  }
  console.log(`The menu has ${MENU.length} items. Restaurant: ${owner.user.restaurant_id}`);
} catch (error) {
  console.error(`FAILED  ${error.cause?.code ?? error.message}`);
  process.exitCode = 1;
}
