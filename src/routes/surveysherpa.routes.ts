import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth.middleware";
import { ROLES } from "../constants/roles";
import {
  deleteImportedSurvey,
  getSurveySherpaDefinitions,
  getSurveySherpaQualifications,
  getSurveySherpaRemoteSurveys,
  getSurveySherpaStatus,
  getSurveySherpaSurveyDetails,
  getSurveySherpaSurveyStats,
  importSingleSurvey,
  postImportSelectedSherpaSurveys,
  postSurveySherpaCredentials,
  postSyncActiveSherpaStatuses,
  postSyncAllSurveys
} from "../controllers/surveysherpa.controller";

const router = Router();

router.use(authenticate);
router.use(authorize(ROLES.ADMIN, ROLES.SURVEY_MANAGER));

router.get("/status", getSurveySherpaStatus);
router.post("/credentials", postSurveySherpaCredentials);
router.get("/definitions", getSurveySherpaDefinitions);
router.get("/qualifications", getSurveySherpaQualifications);
router.get("/surveys", getSurveySherpaRemoteSurveys);
router.get("/surveys/:id", getSurveySherpaSurveyDetails);
router.get("/surveys/:id/stats", getSurveySherpaSurveyStats);
router.post("/surveys/:id/import", importSingleSurvey);
router.delete("/surveys/:id/import", deleteImportedSurvey);
router.post("/import-selected", postImportSelectedSherpaSurveys);
router.post("/sync", postSyncAllSurveys);
router.post("/sync-status", postSyncActiveSherpaStatuses);

export default router;
