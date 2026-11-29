(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const dialog = $("#structureExportDialog");
  const nameInput = $("#structureExportName");
  const status = $("#structureExportStatus");
  const previewCanvas = $("#structureExportPreview");
  const showBounds = $("#structureShowBounds");
  const functionButton = $("#exportStructureFunction");
  const structureButton = $("#exportStructureFile");
  const closeButton = $("#closeStructureExport");
  const cancelButton = $("#cancelStructureExport");
  let preview = null;

  function setStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle("is-error", Boolean(error));
  }

  function normalizedName(value) {
    let name = String(value || "").trim().toLowerCase().replace(/\s+/g, "_");
    if (!name.includes(":")) name = "mystructure:" + name;
    return name;
  }

  function validName(name) {
    if (name.length > 128 || !/^[a-z0-9_-]+:[a-z0-9_/-]+$/.test(name)) return false;
    const [namespace, path] = name.split(":");
    if (!namespace || !path || path.startsWith("/") || path.endsWith("/")) return false;
    return path.split("/").every((part) => part && part !== "." && part !== "..");
  }

  function fileBaseName(name) {
    const path = name.split(":").pop();
    return (path.split("/").filter(Boolean).pop() || "structure") + ".";
  }

  function updateNameReadout() {
    const name = normalizedName(nameInput.value);
    $("#structurePreviewName").textContent = name || "mystructure:untitled_structure";
    $("#structureExportFilename").textContent = fileBaseName(name) + "mcstructure";
  }

  function disposePreview() {
    if (!preview) return;
    preview.dispose();
    preview = null;
  }

  function refreshPreview() {
    if (!dialog.open || !window.BedrockBuilder?.ready) return;
    disposePreview();
    try {
      preview = window.BedrockBuilder.createStructurePreview(previewCanvas, {
        showBoundingBox: showBounds.checked
      });
    } catch (error) {
      setStatus(error.message || "The 3D structure preview could not be started.", true);
    }
  }

  function openExportDialog() {
    const builder = window.BedrockBuilder;
    if (!builder?.ready) {
      setStatus("The builder is still loading. Try again in a moment.", true);
      return;
    }

    const data = builder.getSaveData();
    const size = data.size || { x: 16, y: 16, z: 16 };
    const origin = Array.isArray(data.origin) ? data.origin : [0, 0, 0];

    $("#structureSizeX").textContent = String(size.x);
    $("#structureSizeY").textContent = String(size.y);
    $("#structureSizeZ").textContent = String(size.z);
    $("#structureOriginX").textContent = String(origin[0] ?? 0);
    $("#structureOriginY").textContent = String(origin[1] ?? 0);
    $("#structureOriginZ").textContent = String(origin[2] ?? 0);
    $("#structurePreviewDimensions").textContent = size.x + " × " + size.y + " × " + size.z;
    $("#structureExportBlockCount").textContent = data.blocks.length.toLocaleString() + " BLOCKS";
    functionButton.disabled = data.blocks.length === 0;
    structureButton.disabled = data.blocks.length === 0;

    updateNameReadout();
    setStatus(data.blocks.length
      ? "Rotate the model to inspect the build inside its structure bounds."
      : "Add blocks to the workspace before exporting.");
    if (!dialog.open) dialog.showModal();
    requestAnimationFrame(refreshPreview);
  }

  async function exportFile(format) {
    const name = normalizedName(nameInput.value);
    if (!validName(name)) {
      nameInput.setCustomValidity("Use a Bedrock name such as mystructure:house1. Use lowercase letters, numbers, underscores, hyphens, and optional folders.");
      nameInput.reportValidity();
      nameInput.focus();
      return;
    }
    nameInput.setCustomValidity("");
    if (!window.BedrockBuilder?.ready) {
      setStatus("The builder is not ready yet. Try again in a moment.", true);
      return;
    }

    functionButton.disabled = true;
    structureButton.disabled = true;
    setStatus("Preparing " + (format === "function" ? ".mcfunction" : ".mcstructure") + " export…");
    try {
      const result = await window.BedrockBuilder.exportStructure(format, name);
      if (!result?.ok) throw new Error(result?.error || "The structure could not be exported.");
      setStatus("Downloaded " + result.fileName + " · " + name);
    } catch (error) {
      setStatus(error.message || "The structure could not be exported.", true);
    } finally {
      functionButton.disabled = false;
      structureButton.disabled = false;
    }
  }

  nameInput.addEventListener("input", updateNameReadout);
  nameInput.addEventListener("blur", () => {
    nameInput.value = normalizedName(nameInput.value);
    updateNameReadout();
  });
  showBounds.addEventListener("change", () => preview?.setShowBoundingBox(showBounds.checked));
  functionButton.addEventListener("click", () => exportFile("function"));
  structureButton.addEventListener("click", () => exportFile("structure"));
  closeButton.addEventListener("click", () => dialog.close());
  cancelButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", disposePreview);
  window.addEventListener("bv:open-structure-export", openExportDialog);

  })();