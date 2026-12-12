import assert from "node:assert/strict";
import { afterEach, test, mock } from "node:test";
import { vendorAllocationService } from "../src/services/vendor-allocation/vendor-allocation.service";
import { vendorAllocationRepository as repository } from "../src/repositories/vendor-allocation.repository";
import { PanelSurvey } from "../src/models/PanelSurvey";
import { Vendor } from "../src/models/Vendor";
import { VendorSurveyAllocation } from "../src/models/VendorSurveyAllocation";
import { tokenGeneratorService } from "../src/services/token/token-generator.service";
import { createVendorAllocationsBatch } from "../src/controllers/vendor-allocation.controller";
import { listVendorAllocationsSchema } from "../src/validations/vendor-allocation.validation";
const surveyId = "507f1f77bcf86cd799439011";
const vendorId = "507f1f77bcf86cd799439012";
const payload = { panelSurveyId: surveyId, vendorId, allocatedQuota: 133 };
afterEach(() => mock.restoreAll());

function setup() {
  const records = new Map<string, any>();
  mock.method(repository,"findByVendorAndSurvey",async (v:string,s:string)=>records.get(`${v}:${s}`) ?? null);
  mock.method(repository,"findById",async (id:string)=>[...records.values()].find(record=>record._id===id));
  const survey = {remainingQuota:133,revenuePerComplete:2};
  mock.method(PanelSurvey,"findById",()=>({lean:async()=>survey,select:()=>({lean:async()=>survey})}));
  mock.method(Vendor,"findById",()=>({select:()=>({lean:async()=>({status:"active"})})}));
  mock.method(VendorSurveyAllocation,"findOne",()=>({sort:()=>({select:()=>({lean:async()=>null})})}));
  mock.method(tokenGeneratorService,"generateUniqueAllocationSlug",async()=>"ALC7X9K2P4");
  const create=mock.method(repository,"create",async (data:any)=>{
    if(records.has(data.allocationKey)) throw Object.assign(new Error("duplicate"),{code:11000});
    const result={...data,_id:String(records.size+1)};
    records.set(data.allocationKey,result);
    return result;
  });
  return {records,create};
}

test("existing assignments of every status are skipped without quota changes",async()=>{
  const {records,create}=setup();
  for(const status of ["active","paused","completed","closed"]){
    const existing={_id:"old",status,allocatedQuota:30};
    records.set(`${vendorId}:${surveyId}`,existing);
    const result=await vendorAllocationService.create(payload);
    assert.equal(result.skipped,true);
    assert.equal(result.allocation,existing);
  }
  assert.equal(create.mock.callCount(),0);
});

test("the same survey can still be allocated to different vendors",async()=>{
  const {records}=setup();
  assert.equal((await vendorAllocationService.create(payload)).skipped,false);
  assert.equal((await vendorAllocationService.create({...payload,vendorId:"507f1f77bcf86cd799439013"})).skipped,false);
  assert.equal(records.size,2);
});

test("concurrent duplicate requests return one creation and one skip",async()=>{
  const {records}=setup();
  const results=await Promise.all([vendorAllocationService.create(payload),vendorAllocationService.create(payload)]);
  assert.deepEqual(results.map(result=>result.skipped).sort(),[false,true]);
  assert.equal(records.size,1);
  const index=VendorSurveyAllocation.schema.indexes().find(([keys])=>keys.allocationKey===1);
  assert.equal(index?.[1].unique,true);
  assert.equal(index?.[1].sparse,true);
});

test("mixed and all-duplicate batches report skipped counts without failing",async()=>{
  setup();
  const invoke=async()=>{
    let response:any;
    const res={statusCode:0,status(code:number){this.statusCode=code;return this;},json(body:any){response=body;}};
    await createVendorAllocationsBatch({body:{allocations:[payload,payload]},user:{_id:vendorId}},res,(error:unknown)=>{throw error;});
    return {response,status:res.statusCode};
  };
  const first=await invoke();
  assert.equal(first.response.data.created.length,1);
  assert.equal(first.response.data.skipped,1);
  assert.equal(first.response.data.failed,0);
  const again=await invoke();
  assert.equal(again.status,200);
  assert.equal(again.response.data.created.length,0);
  assert.equal(again.response.data.skipped,2);
});

test("survey listing accepts 500 per page but rejects larger values",()=>{
  assert.equal(listVendorAllocationsSchema.validate({params:{},query:{pageSize:500}}).error,undefined);
  assert.ok(listVendorAllocationsSchema.validate({params:{},query:{pageSize:501}}).error);
});
