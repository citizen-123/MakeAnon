import { Router, Request } from 'express';
import {
  signup,
  login,
  getProfile,
  updateProfile,
  changePassword,
  deleteAccount,
} from '../controllers/authController';
import { authenticate } from '../middleware/auth';
import { handleValidationErrors } from '../middleware/errorHandler';
import { lazyLimiter } from '../middleware/rateLimiter';
import {
  validateSignup,
  validateLogin,
  validateChangePassword,
} from '../middleware/validation';
import { hashEmail } from '../utils/encryption';

const router = Router();

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

const tooManyRequests = {
  success: false,
  error: 'Too many attempts. Please try again later.',
};

// Login: 10 attempts / 15 min per client IP
const loginIpLimiter = lazyLimiter('rl:login:ip:', {
  windowMs: FIFTEEN_MINUTES,
  limit: 10,
  message: tooManyRequests,
});

// Login: 5 failed attempts / 15 min per target account (keyed by email HMAC,
// so plaintext addresses never reach Redis). Successful logins don't count.
const loginAccountLimiter = lazyLimiter('rl:login:acct:', {
  windowMs: FIFTEEN_MINUTES,
  limit: 5,
  message: tooManyRequests,
  skipSuccessfulRequests: true,
  keyGenerator: (req: Request) => {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    return hashEmail(email);
  },
});

// Signup: 5 / hour per client IP (also limits account enumeration via 409)
const signupIpLimiter = lazyLimiter('rl:signup:ip:', {
  windowMs: ONE_HOUR,
  limit: 5,
  message: tooManyRequests,
});

// Public routes
router.post('/signup', signupIpLimiter, validateSignup, handleValidationErrors, signup);
router.post(
  '/login',
  loginIpLimiter,
  validateLogin,
  handleValidationErrors,
  loginAccountLimiter,
  login
);

// Protected routes
router.get('/profile', authenticate, getProfile);
router.put('/profile', authenticate, updateProfile);
router.post('/change-password', authenticate, validateChangePassword, handleValidationErrors, changePassword);
router.delete('/account', authenticate, deleteAccount);

export default router;
