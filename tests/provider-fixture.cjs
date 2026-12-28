// Injected only by tests/payments.cjs in its isolated server process.
const { createRequire } = require('node:module');
const { randomUUID } = require('node:crypto');
const server = createRequire(process.argv[1]);
const path = server.resolve('razorpay');
const orders = new Map();
const refunds = new Map();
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
    fetchMultipleRefund: async id => ({items: refunds.has(id) ? [refunds.get(id)] : []}),
    refund: async (id, data) => {
      if (refunds.has(id)) throw Error('duplicate provider refund');
      const payment = await this.payments.fetch(id);
      if (payment.amount !== data.amount || !data.receipt) throw Error('invalid refund');
      const result = {id:'rfnd_'+id, payment_id:id, currency:payment.currency, amount:data.amount, status:'processed'};
      refunds.set(id,result);
      if (data.amount === 300) throw Error('Simulated lost response after refund');
      return result;
    },
    fetch: async id => {
      const order_id = 'order_' + id.slice(4,36);
      const {amount, currency} = orders.get(order_id);
      return { id, order_id, amount: id.endsWith('mismatch') ? 1 : amount, currency: id.endsWith('wrongfx') ? 'INR' : currency,
        captured: !id.endsWith('pending'), status: id.endsWith('pending') ? 'authorized' : 'captured' };
    },
  };
}
server.cache[path] = { id:path, filename:path, loaded:true, exports:TestRazorpay };
