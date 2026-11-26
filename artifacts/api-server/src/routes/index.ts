import { Router, type IRouter } from "express";
import healthRouter from "./health";
import sellersRouter from "./sellers";
import serviceRequestRouter from "./service-request";
import viewingRequestRouter from "./viewing-request";
import adminRouter from "./admin/index";
import publicRouter from "./public";
import seoRouter from "./seo";
import avatarsRouter from "./avatars";
import storageRouter from "./storage";

const router: IRouter = Router();

router.use(healthRouter);
router.use(sellersRouter);
router.use(serviceRequestRouter);
router.use(viewingRequestRouter);
router.use("/admin", adminRouter);
router.use(storageRouter);
router.use(seoRouter);
router.use(avatarsRouter);
router.use(publicRouter);

export default router;
