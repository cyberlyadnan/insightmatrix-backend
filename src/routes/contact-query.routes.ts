import { Router } from "express";
import multer from "multer";
import { ApiError } from '../utils/ApiError';
import {
  deleteContactQuery,
  listContactQueries,
  listContactSubjects,
  submitContactQuery,
  submitFeasibilityQuery,
  updateContactQuery,
  updateContactQueryStatus
} from '../controllers/contact-query.controller';
import { authenticate, authorize } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import {
  listContactQueriesSchema,
  paramsIdSchema,
  submitContactQuerySchema,
  submitFeasibilityQuerySchema,
  updateContactQuerySchema,
  updateContactQueryStatusSchema
} from '../validations/contact-query.validation';
import { ROLES } from '../constants/roles';

const ALLOWED_BRIEF_MIME_PREFIXES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.",
  "application/vnd.ms-excel",
  "text/csv",
  "text/plain",
  "image/"
];

const briefUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    const allowed = ALLOWED_BRIEF_MIME_PREFIXES.some((prefix) => file.mimetype.startsWith(prefix));
    if (!allowed) {
      cb(
        new ApiError(
          400,
          "Unsupported file type. Allowed formats: PDF, DOC, DOCX, XLS, XLSX, CSV, TXT, PNG, JPG."
        )
      );
      return;
    }
    cb(null, true);
  }
});

const router = Router();

router.get("/subjects", listContactSubjects);
router.post("/", validate(submitContactQuerySchema), submitContactQuery);
router.post(
  "/feasibility",
  briefUpload.array("documents", 5),
  validate(submitFeasibilityQuerySchema),
  submitFeasibilityQuery
);

router.use(authenticate, authorize(ROLES.ADMIN, ROLES.SURVEY_MANAGER));
router.get("/", validate(listContactQueriesSchema), listContactQueries);
router.patch("/:id", validate(updateContactQuerySchema), updateContactQuery);
router.patch("/:id/status", validate(updateContactQueryStatusSchema), updateContactQueryStatus);
router.delete("/:id", validate(paramsIdSchema), deleteContactQuery);

export default router;
