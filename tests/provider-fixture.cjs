// Injected only by tests/payments.cjs in its isolated server process.
const { createRequire } = require('node:module');
const { randomUUID } = require('node:crypto');
const server = createRequire(process.argv[1]);
const path = server.resolve('razorpay');
const orders = new Map();
class TestRazorpay {
  orders = {
    create: async data => {
      const id = 'order_' + randomUUID().replaceAll('-', '');
      const order = { ...data, id };
      orders.set(id, order);
      return order;
    },
    fetchPayments: async id => ({items:[await this.payments.fetch('pay_' + id.slice(6))]}),
    all: async () => ({ items: [] }),
  };
  payments = {
    fetch: async id => {
      const order_id = 'order_' + id.slice(4,36);
      const {amount, currency} = orders.get(order_id);
      return { id, order_id, amount: id.endsWith('mismatch') ? 1 : amount, currency,
        captured: !id.endsWith('pending'), status: id.endsWith('pending') ? 'authorized' : 'captured' };
    },
  };
}
server.cache[path] = { id:path, filename:path, loaded:true, exports:TestRazorpay };
