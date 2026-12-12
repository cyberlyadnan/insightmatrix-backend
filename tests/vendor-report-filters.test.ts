import assert from "node:assert/strict";
import { afterEach, test, mock } from "node:test";
import { normalizeVendorCountry, vendorSurveyCountries } from "../src/utils/vendor-country";
import { fetchVendorApiTrafficReport, fetchVendorHourlyReport } from "../src/services/vendor-portal-reports.service";
import { Vendor } from "../src/models/Vendor";
import { VendorSurveyAllocation } from "../src/models/VendorSurveyAllocation";
import { VendorRespondentSession } from "../src/models/VendorRespondentSession";
const id="507f1f77bcf86cd799439011";
afterEach(()=>mock.restoreAll());

test("report country normalization covers ISO codes, names, aliases and Global",()=>{
 assert.equal(normalizeVendorCountry("United Kingdom"),"GB");
 assert.equal(normalizeVendorCountry("uk"),"GB");
 assert.equal(normalizeVendorCountry("United States"),"US");
 assert.deepEqual(vendorSurveyCountries([]),["GLOBAL"]);
 assert.deepEqual(vendorSurveyCountries(["UK","GB"]),["GB"]);
});

test("traffic search combines literal search, country, status, date and page without losing vendor scope",async()=>{
 mock.method(Vendor,"findById",()=>({select:()=>({lean:async()=>({})})}));
 mock.method(VendorSurveyAllocation,"find",()=>({populate:()=>({select:()=>({lean:async()=>[{_id:id,panelSurveyId:{surveyName:"Study [2026]",targetCountries:[]}}]})})}));
 let captured:any;
 let skipValue=0,limitValue=0;
 mock.method(VendorRespondentSession,"find",(match:any)=>{captured=match;return {sort:()=>({skip:(skip:number)=>{skipValue=skip;return {limit:(limit:number)=>{limitValue=limit;return {select:()=>({lean:async()=>[]})};}};}})}});
 mock.method(VendorRespondentSession,"countDocuments",async()=>0);
 mock.method(VendorRespondentSession,"aggregate",async()=>[]);
 await fetchVendorApiTrafficReport(id,{country:"GLOBAL",status:"drop_out",search:"[2026]",dateFrom:"2026-12-01",dateTo:"2026-12-12",page:2,pageSize:500});
 assert.equal(String(captured.vendorId),id);
 assert.equal(String(captured.allocationId.$in[0]),id);
 assert.deepEqual(captured.status,{$in:["started","redirected"]});
 assert.equal(captured.createdAt.$gte.toISOString(),"2026-12-01T00:00:00.000Z");
 assert.equal(captured.$or[0].vendorRespondentToid.test("[2026]"),true);
 assert.equal(captured.$or[0].vendorRespondentToid.test("2"),false);
 assert.equal(skipValue,500);assert.equal(limitValue,500);
});

test("hourly filters combine allocation and normalized country",async()=>{
 mock.method(VendorSurveyAllocation,"find",()=>({populate:()=>({select:()=>({sort:()=>({lean:async()=>[{_id:id,panelSurveyId:{targetCountries:["United Kingdom"]}}]})})})}));
 let captured:any;
 mock.method(VendorRespondentSession,"find",(match:any)=>{captured=match;return {select:()=>({lean:async()=>[]})};});
 await fetchVendorHourlyReport(id,{allocationId:id,country:"UK",status:"complete"});
 assert.equal(String(captured.allocationId),id);
 assert.equal(captured.status,"complete");
 assert.equal(String(captured.vendorId),id);
});
