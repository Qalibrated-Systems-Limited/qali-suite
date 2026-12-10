/**
 * What can be attached to which inventory record, and the kinds of document
 * each one usually needs. Shared by the attachment panel and its actions.
 */
export const INVENTORY_DOC_ENTITIES = Object.freeze({
  product: {
    label: "Product",
    table: "products",
    categories: [
      ["datasheet", "Data sheet / specification"],
      ["sds", "Safety data sheet (SDS/MSDS)"],
      ["certificate", "Certificate (CoC, calibration, test)"],
      ["warranty", "Warranty"],
      ["manual", "Manual / instructions"],
      ["photo", "Photo"],
      ["other", "Other"],
    ],
  },
  goods_receipt: {
    label: "Goods receipt",
    table: "goods_receipts",
    categories: [
      ["delivery_note", "Delivery note"],
      ["supplier_invoice", "Supplier invoice"],
      ["certificate", "Certificate (CoC, calibration, test)"],
      ["inspection", "Inspection report"],
      ["photo", "Photo of goods / damage"],
      ["other", "Other"],
    ],
  },
  stock_adjustment: {
    label: "Stock adjustment",
    table: "stock_adjustments",
    categories: [
      ["evidence_photo", "Photo evidence"],
      ["damage_report", "Damage / incident report"],
      ["police_abstract", "Police abstract (theft)"],
      ["disposal_certificate", "Disposal / destruction certificate"],
      ["count_sheet", "Signed count sheet"],
      ["other", "Other"],
    ],
  },
  stock_count: {
    label: "Stock count",
    table: "stock_counts",
    categories: [
      ["count_sheet", "Signed count sheet"],
      ["photo", "Photo"],
      ["reconciliation", "Reconciliation notes"],
      ["other", "Other"],
    ],
  },
  nonconformance: {
    label: "NCR",
    table: "nonconformances",
    categories: [
      ["evidence_photo", "Photo evidence"],
      ["supplier_correspondence", "Supplier correspondence"],
      ["credit_note", "Supplier credit note"],
      ["inspection", "Inspection / test report"],
      ["return_note", "Return note / waybill"],
      ["other", "Other"],
    ],
  },
  supplier: {
    label: "Supplier",
    table: "parties",
    categories: [
      ["kra_pin_certificate", "KRA PIN certificate"],
      ["tax_compliance", "Tax compliance certificate"],
      ["incorporation", "Certificate of incorporation / registration"],
      ["cr12", "CR12 (directors)"],
      ["business_permit", "Business permit"],
      ["bank_letter", "Bank letter / cancelled cheque"],
      ["company_profile", "Company profile"],
      ["other", "Other"],
    ],
  },
  sop: {
    label: "SOP",
    table: "sops",
    // Who may attach, beyond the stock roles: SOP authors and reviewers.
    roles: ["Manager", "HR Manager", "Store Manager"],
    categories: [
      ["sop_document", "SOP document (controlled copy)"],
      ["form_template", "Form / template"],
      ["work_instruction", "Work instruction"],
      ["review_record", "Review / approval record"],
      ["superseded", "Superseded version"],
      ["other", "Other"],
    ],
  },
  qms_nc: {
    label: "Nonconformance (quality)",
    table: "qms_nonconformances",
    roles: ["Manager", "HR Manager"],
    categories: [
      ["evidence", "Objective evidence"],
      ["audit_report", "Audit report / finding"],
      ["root_cause", "Root-cause analysis"],
      ["corrective_action", "Corrective action evidence"],
      ["closure", "Closure / effectiveness evidence"],
      ["photo", "Photo"],
      ["other", "Other"],
    ],
  },
  stock_request: {
    label: "Requisition",
    table: "stock_requests",
    categories: [
      ["quotation", "Quotation"],
      ["approval", "Signed approval"],
      ["specification", "Specification"],
      ["photo", "Photo"],
      ["other", "Other"],
    ],
  },
});

export const docCategoryLabel = (entityType, category) =>
  INVENTORY_DOC_ENTITIES[entityType]?.categories.find(([v]) => v === category)?.[1] ?? "Other";
