import { Sequelize } from 'sequelize';
import pg from 'pg';
import mysql2 from 'mysql2';
import dotenv from 'dotenv';

dotenv.config();

const connectionUrl = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
const isPostgres =
  Boolean(connectionUrl) ||
  process.env.DB_DIALECT === 'postgres' ||
  (process.env.DB_HOST && /supabase\.(co|com)/i.test(process.env.DB_HOST));

const poolConfig = {
  max: 5,
  min: 0,
  acquire: 30000,
  idle: 10000
};

let sequelize;

if (isPostgres) {
  const useSsl = process.env.DB_SSL !== 'false';
  const sslOptions = useSsl
    ? {
        ssl: {
          require: true,
          rejectUnauthorized: false
        }
      }
    : {};

  if (connectionUrl) {
    sequelize = new Sequelize(connectionUrl, {
      dialect: 'postgres',
      dialectModule: pg,
      logging: false,
      pool: poolConfig,
      dialectOptions: sslOptions
    });
  } else {
    sequelize = new Sequelize(
      process.env.DB_NAME || 'postgres',
      process.env.DB_USER || 'postgres',
      process.env.DB_PASS || process.env.DB_PASSWORD || '',
      {
        host: process.env.DB_HOST || 'localhost',
        port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 5432,
        dialect: 'postgres',
        dialectModule: pg,
        logging: false,
        pool: poolConfig,
        dialectOptions: sslOptions
      }
    );
  }
} else {
  const dbHost = process.env.DB_HOST || 'localhost';
  const dbPort = process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306;
  const useSsl =
    process.env.DB_SSL === 'true' ||
    (process.env.DB_SSL !== 'false' &&
      /aivencloud\.com|tidbcloud\.com|psdb\.cloud/i.test(dbHost));

  sequelize = new Sequelize(
    process.env.DB_NAME || 'hyperlocal_connect',
    process.env.DB_USER || 'root',
    process.env.DB_PASS || process.env.DB_PASSWORD || '',
    {
      host: dbHost,
      port: dbPort,
      dialect: 'mysql',
      dialectModule: mysql2,
      logging: false,
      pool: poolConfig,
      ...(useSsl
        ? {
            dialectOptions: {
              ssl: {
                require: true,
                rejectUnauthorized: false
              }
            }
          }
        : {})
    }
  );
}

export default sequelize;
