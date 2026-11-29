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
  const sizeInputs = [$("#structureSizeX"), $("#structureSizeY"), $("#structureSizeZ")];
  const placementInputs = [$("#structureOriginX"), $("#structureOriginY"), $("#structureOriginZ")];
  const previewDimensions = $("#structurePreviewDimensions");
  const previewPlacement = $("#structurePreviewPlacement");
  let preview = null;
  let currentData = null;
  let coordinateMode = "relative";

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

  function currentSettings() {
    return {
      size: { x: sizeInputs[0].valueAsNumber, y: sizeInputs[1].valueAsNumber, z: sizeInputs[2].valueAsNumber },
      placement: placementInputs.map((input) => input.valueAsNumber),
      coordinateMode
    };
  }

  function settingsError(settings) {
    const sizeValues = [settings.size.x, settings.size.y, settings.size.z];
    if (sizeValues.some((value) => !Number.isInteger(value) || value < 1 || value > (currentData?.maxDimension || 256))) {
      return "Size values must be whole numbers within your workspace limit.";
    }
    const volume = settings.size.x * settings.size.y * settings.size.z;
    if (!Number.isSafeInteger(volume) || volume > (currentData?.maxVolume || 1048576)) {
      return "These dimensions exceed your current structure volume limit.";
    }
    if (settings.placement.length !== 3 || settings.placement.some((value) =>
      !Number.isInteger(value) || Math.abs(value) > 30000000)) {
      return "Placement values must be whole numbers between -30000000 and 30000000.";
    }
    return "";
  }

  function selectedBlockCount(settings) {
    if (!currentData?.blocks) return 0;
    return currentData.blocks.filter((block) =>
      block.x >= 0 && block.y >= 0 && block.z >= 0 &&
      block.x < settings.size.x && block.y < settings.size.y && block.z < settings.size.z
    ).length;
  }

  function updateLiveSettings() {
    const settings = currentSettings();
    const error = settingsError(settings);
    const selectedCount = error ? 0 : selectedBlockCount(settings);
    sizeInputs.forEach((input) => input.setCustomValidity(error));
    placementInputs.forEach((input) => input.setCustomValidity(error));
    functionButton.disabled = Boolean(error) || selectedCount === 0;
    structureButton.disabled = Boolean(error) || selectedCount === 0;

    if (error) {
      setStatus(error, true);
      return;
    }

    previewDimensions.textContent = `${settings.size.x} × ${settings.size.y} × ${settings.size.z}`;
    const placementText = settings.placement.map((value) =>
      coordinateMode === "absolute" ? String(value) : (value === 0 ? "~" : `~${value}`)
    ).join(" ");
    previewPlacement.textContent = `${coordinateMode.toUpperCase()} · ${placementText}`;
    $("#structureExportBlockCount").textContent = `${selectedCount.toLocaleString()} BLOCKS`;
    preview?.updateSettings(settings);

    if (selectedCount === 0) {
      setStatus("The current size excludes every placed block. Increase the size to include your build.", true);
    } else {
      setStatus(`Live preview updated · ${selectedCount.toLocaleString()} blocks inside the selected bounds.`);
    }
  }

  function refreshPreview() {
    if (!dialog.open || !window.BedrockBuilder?.ready) return;
    disposePreview();
    try {
      preview = window.BedrockBuilder.createStructurePreview(previewCanvas, {
        showBoundingBox: showBounds.checked,
        settings: currentSettings()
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
    currentData = data;
    coordinateMode = data.coordinateMode === "absolute" ? "absolute" : "relative";
    const size = data.size || { x: 16, y: 16, z: 16 };
    const placement = Array.isArray(data.origin) ? data.origin : [0, 0, 0];
    const sizeValues = [size.x, size.y, size.z];
    const maxDimension = data.maxDimension || 256;

    sizeInputs.forEach((input, index) => {
      input.min = "1";
      input.max = String(maxDimension);
      input.value = String(sizeValues[index]);
    });
    placementInputs.forEach((input, index) => {
      input.min = "-30000000";
      input.max = "30000000";
      input.value = String(placement[index] ?? 0);
    });

    updateNameReadout();
    if (!dialog.open) dialog.showModal();
    updateLiveSettings();
    if (!data.blocks.length) {
      setStatus("Add blocks to the workspace before exporting.", true);
      functionButton.disabled = true;
      structureButton.disabled = true;
    }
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
    const settings = currentSettings();
    const valueError = settingsError(settings);
    if (valueError || selectedBlockCount(settings) === 0) {
      setStatus(valueError || "Increase the structure size to include at least one placed block.", true);
      updateLiveSettings();
      return;
    }
    if (!window.BedrockBuilder?.ready) {
      setStatus("The builder is not ready yet. Try again in a moment.", true);
      return;
    }

    functionButton.disabled = true;
    structureButton.disabled = true;
    setStatus("Preparing " + (format === "function" ? ".mcfunction" : ".mcstructure") + " export…");
    try {
      const result = await window.BedrockBuilder.exportStructure(format, name, settings);
      if (!result?.ok) throw new Error(result?.error || "The structure could not be exported.");
      setStatus("Downloaded " + result.fileName + " · " + name);
    } catch (error) {
      setStatus(error.message || "The structure could not be exported.", true);
    } finally {
      updateLiveSettings();
    }
  }

  nameInput.addEventListener("input", updateNameReadout);
  [...sizeInputs, ...placementInputs].forEach((input) => {
    input.addEventListener("input", updateLiveSettings);
    input.addEventListener("change", updateLiveSettings);
  });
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