const { Client } = require('pg');

/** Recrea la base `auth_test` para que cada ejecución empiece limpia. */
module.exports = async () => {
  require('./e2e-env');
  const client = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: 'postgres',
  });
  await client.connect();
  await client.query('DROP DATABASE IF EXISTS auth_test WITH (FORCE)');
  await client.query('CREATE DATABASE auth_test');
  await client.end();
};
