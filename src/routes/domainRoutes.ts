import { Router } from 'express';
import {
  listDomains,
  getDomain,
  createDomainHandler,
  updateDomainHandler,
  deleteDomainHandler,
  toggleDomainHandler,
} from '../controllers/domainController';
import { authenticate, requireAdmin } from '../middleware/auth';

const router = Router();

// Public routes
router.get('/', listDomains);
router.get('/:id', getDomain);

// Admin routes
router.post('/', authenticate, requireAdmin, createDomainHandler);
router.put('/:id', authenticate, requireAdmin, updateDomainHandler);
router.patch('/:id', authenticate, requireAdmin, updateDomainHandler);
router.delete('/:id', authenticate, requireAdmin, deleteDomainHandler);
router.post('/:id/toggle', authenticate, requireAdmin, toggleDomainHandler);

export default router;
