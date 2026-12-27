import dotenv from 'dotenv';

// Load environment variables first
dotenv.config();

import app from './app';
import { startSmtpServer, stopSmtpServer } from './services/smtpServer';
import { verifyConnection } from './services/emailService';
import { connectRedis, disconnectRedis } from './services/redis';
import { initializeDomainsFromEnv } from './services/domainService';
import { verifyEncryptionSetup } from './utils/encryption';
import prisma, { disconnectDatabase } from './services/database';
import { runCleanup } from './services/aliasCleanup';
import logger from './utils/logger';

const PORT = parseInt(process.env.PORT || '3000');
const HOST = process.env.HOST || '0.0.0.0';

async function main() {
  try {
    logger.info('Starting MakeAnon Email Masking Service...');

    // Verify encryption setup (REQUIRED for email privacy)
    if (!process.env.MASTER_ENCRYPTION_KEY) {
      logger.error('MASTER_ENCRYPTION_KEY is not set! Email encryption is required for privacy.');
      logger.error('Generate a key with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
      process.exit(1);
    }

    if (!verifyEncryptionSetup()) {
      logger.error('Encryption setup verification failed! Check your MASTER_ENCRYPTION_KEY.');
      process.exit(1);
    }
    logger.info('Email encryption verified');

    // Connect to database
    await prisma.$connect();
    logger.info('Database connected successfully');

    // Connect to Redis (optional but recommended)
    const redisConnected = await connectRedis();
    if (!redisConnected) {
      logger.warn('Redis not connected. Rate limiting and caching will be limited.');
    }

    // Initialize domains from environment variable
    await initializeDomainsFromEnv();

    // Verify outbound SMTP connection
    if (process.env.SMTP_OUTBOUND_HOST) {
      const smtpConnected = await verifyConnection();
      if (!smtpConnected) {
        logger.warn('Outbound SMTP connection could not be verified. Email forwarding may not work.');
      }
    } else {
      logger.warn('Outbound SMTP host not configured. Email forwarding will not work.');
    }

    // Start HTTP API server
    const server = app.listen(PORT, HOST, () => {
      logger.info(`MakeAnon API server running on http://${HOST}:${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
      logger.info(`API Documentation: http://${HOST}:${PORT}/api/v1/health`);
    });

    // Start SMTP server for receiving emails
    const smtpEnabled = process.env.SMTP_ENABLED !== 'false';
    if (smtpEnabled) {
      try {
        startSmtpServer();

        // Warn if TLS is not enabled in production
        if (process.env.NODE_ENV === 'production' && process.env.SMTP_TLS_ENABLED !== 'true') {
          logger.warn('SMTP TLS is not enabled. Inbound emails are not encrypted in transit. Set SMTP_TLS_ENABLED=true and configure TLS certificates.');
        }
      } catch (error) {
        logger.error('Failed to start SMTP server:', error);
        logger.warn('SMTP server disabled. You can still use the API, but email receiving won\'t work.');
      }
    } else {
      logger.info('SMTP server disabled by configuration');
    }

    // Schedule cleanup job
    const cleanupInterval = parseInt(process.env.CLEANUP_INTERVAL_HOURS || '1') * 60 * 60 * 1000;
    const cleanupJob = setInterval(async () => {
      try {
        await runCleanup();
        logger.debug('Cleanup job completed');
      } catch (error) {
        logger.error('Cleanup job failed:', error);
      }
    }, cleanupInterval);

    // Graceful shutdown: drain active servers BEFORE closing Redis/Postgres
    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`${signal} received. Starting graceful shutdown...`);

      clearInterval(cleanupJob);

      const forceExit = setTimeout(() => {
        logger.warn('Graceful shutdown timed out; forcing exit');
        process.exit(1);
      }, 10000);
      forceExit.unref();

      await Promise.allSettled([
        new Promise<void>((resolve) => {
          server.close(() => {
            logger.info('HTTP server closed');
            resolve();
          });
        }),
        stopSmtpServer().catch((error) => {
          logger.error('Error stopping SMTP server:', error);
        }),
      ]);

      await disconnectRedis().catch((error) => {
        logger.error('Error disconnecting Redis:', error);
      });
      await disconnectDatabase().catch((error) => {
        logger.error('Error disconnecting database:', error);
      });

      clearTimeout(forceExit);
      logger.info('Shutdown complete');
      process.exit(0);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    logger.info('MakeAnon is ready to accept connections');

  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

main();
