import winston from 'winston';

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.printf(({ level, message, timestamp, stack }) => {
    return `${timestamp} [${level.toUpperCase()}]: ${stack || message}`;
  })
);

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  format: logFormat,
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        logFormat
      ),
    }),
  ],
});

// Add rotated file transports in production so logs cannot fill the disk
if (process.env.NODE_ENV === 'production') {
  const fileLimit = { maxsize: 10 * 1024 * 1024, maxFiles: 5, tailable: true };
  logger.add(
    new winston.transports.File({ filename: 'logs/error.log', level: 'error', ...fileLimit })
  );
  logger.add(
    new winston.transports.File({ filename: 'logs/combined.log', ...fileLimit })
  );
}

export default logger;
