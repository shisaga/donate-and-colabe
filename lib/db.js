import { MongoClient } from 'mongodb';

const MONGO_URL = process.env.MONGO_URL;
const DB_NAME = process.env.DB_NAME || 'donate_colab';

const mongoOptions = {
  maxPoolSize: 5,
  minPoolSize: 0,
  serverSelectionTimeoutMS: 10000,
  connectTimeoutMS: 10000,
};

export function isTopologyClosed(err) {
  const msg = String(err?.message || err?.code || err?.name || '');
  return /topology is closed/i.test(msg) || err?.name === 'MongoTopologyClosedError';
}

export function resetMongo() {
  const g = globalThis;
  const stale = g.__mongoClient;
  g.__mongoClient = null;
  g.__mongoConnect = null;
  if (stale) stale.close().catch(() => {});
}

async function connectMongo() {
  const g = globalThis;
  if (!g.__mongoConnect) {
    g.__mongoConnect = new MongoClient(MONGO_URL, mongoOptions).connect()
      .then((connected) => {
        g.__mongoClient = connected;
        connected.on('close', () => {
          if (g.__mongoClient === connected) resetMongo();
        });
        return connected;
      })
      .catch((err) => {
        resetMongo();
        throw err;
      });
  }
  return g.__mongoConnect;
}

export async function getDb() {
  if (!MONGO_URL) {
    const err = new Error('Database is not configured');
    err.status = 503;
    throw err;
  }
  let client;
  try {
    client = await connectMongo();
    await client.db('admin').command({ ping: 1 });
  } catch {
    resetMongo();
    client = await connectMongo();
    await client.db('admin').command({ ping: 1 });
  }
  return client.db(DB_NAME);
}
