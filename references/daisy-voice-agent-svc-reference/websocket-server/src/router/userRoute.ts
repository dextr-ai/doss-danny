import { RequestHandler, Router } from 'express';
import { UserController } from '../controller/userController';
import { requireCoreAdmin } from '../middleware/requireCoreAdmin';
import { UserRepository } from '../repositories/UserRepository';
import { UserService } from '../services/user/userService';

const userRepository = new UserRepository();
const userService = new UserService(userRepository);
const userController = new UserController(userService);

const userRouter = Router();
userRouter.get('/:id', userController.getUserById as RequestHandler);
userRouter.patch('/:id', userController.updateUser as RequestHandler);
userRouter.delete('/:id', userController.deleteUser as RequestHandler);
userRouter.post('/', userController.createUser as RequestHandler);
userRouter.get('/', userController.getUsers as RequestHandler);

/**
 * Mounted at /user ahead of `authMiddleware` + userRouter: these routes take only a Core admin
 * JWT, and being matched first keeps PATCH /user/password from reaching PATCH /user/:id.
 */
export const coreAdminUserRouter = Router();
coreAdminUserRouter.patch(
  '/password',
  requireCoreAdmin,
  userController.updatePassword as RequestHandler,
);

export default userRouter;
