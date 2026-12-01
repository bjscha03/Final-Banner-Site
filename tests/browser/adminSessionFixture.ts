// Unsigned test-only session. Protected endpoints are intercepted by the tests.
// Match the browser's identity/expiry format without changing server validation.
export const ADMIN_SESSION = `${Buffer.from(JSON.stringify({
  sub: '00000000-0000-0000-0000-000000000001', admin: true, exp: 4102444800,
})).toString('base64url')}.browser-test-signature`;
