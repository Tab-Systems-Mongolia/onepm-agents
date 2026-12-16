export const approvalResponse = (method: string) => {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { decision: "decline" };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { decision: "abort" };
    case "item/permissions/requestApproval":
      return { permissions: {}, scope: "turn" };
    default:
      return null;
  }
};

export const textInput = (text: string) => [
  { type: "text", text, text_elements: [] },
];
