import { Router } from "express";
import { ROLES } from "../constants/roles";
import { authenticate, authorize } from "../middleware/auth.middleware";
import {
  getGoWebSurveysDefinitions,
  getGoWebSurveysDetails,
  getGoWebSurveysProfileQuestions,
  getGoWebSurveysQuotaStatus,
  getGoWebSurveysReconcile,
  getGoWebSurveysRemoteSurveys,
  getGoWebSurveysStatus,
  importSingleGoWebSurvey,
  postGoWebSurveysCredentials,
  postGoWebSurveysProfileAnswers,
  postRegisterGoWebSurveysEntryLink,
  postSyncAllGoWebSurveys
} from "../controllers/gowebsurveys.controller";

const router = Router();

router.use(authenticate);
router.use(authorize(ROLES.ADMIN, ROLES.SURVEY_MANAGER));

router.get("/status", getGoWebSurveysStatus);
router.post("/credentials", postGoWebSurveysCredentials);
router.get("/definitions", getGoWebSurveysDefinitions);
router.get("/profile-questions", getGoWebSurveysProfileQuestions);
router.post("/profile-answers", postGoWebSurveysProfileAnswers);
router.get("/surveys", getGoWebSurveysRemoteSurveys);
router.get("/surveys/:id", getGoWebSurveysDetails);
router.get("/surveys/:id/quotas", getGoWebSurveysQuotaStatus);
router.post("/surveys/:id/register", postRegisterGoWebSurveysEntryLink);
router.get("/surveys/:id/reconcile", getGoWebSurveysReconcile);
router.post("/surveys/:id/import", importSingleGoWebSurvey);
router.post("/sync", postSyncAllGoWebSurveys);

export default router;
