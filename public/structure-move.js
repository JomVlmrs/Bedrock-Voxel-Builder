(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const dialog = $("#structureMoveDialog");
  const canvas = $("#structureMovePreview");
  const status = $("#structureMoveStatus");
  const applyButton = $("#applyStructureMove");
  const closeButton = $("#closeStructureMove");
  const cancelButton = $("#cancelStructureMove");
  const resetButton = $("#resetStructureMove");
  const offsetInputs = [$("#moveOffsetX"), $("#moveOffsetY"), $("#moveOffsetZ")];
  const sourceBoundsOutput = $("#moveSourceBounds");
  const targetBoundsOutput = $("#moveTargetBounds");
  const dimensionsOutput = $("#moveDimensions");
  const countOutput = $("#moveBlockCount");
  const offsetSummary = $("#moveOffsetSummary");
  const previewDimensions = $("#movePreviewDimensions");
  const previewRange = $("#movePreviewRange");

  let currentData = null;
  let sourceBounds = null;
  let preview = null;

  function setStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle("is-error", Boolean(error));
  }

  function disposePreview() {
    if (!preview) return;
    preview.dispose();
    preview = null;
  }

  function boundsFor(blocks) {
    if (!Array.isArray(blocks) || !blocks.length) return null;
    return blocks.reduce((bounds, block) => ({
      minX: Math.min(bounds.minX, block.x),
      minY: Math.min(bounds.minY, block.y),
      minZ: Math.min(bounds.minZ, block.z),
      maxX: Math.max(bounds.maxX, block.x),
      maxY: Math.max(bounds.maxY, block.y),
      maxZ: Math.max(bounds.maxZ, block.z)
    }), {
      minX: Infinity, minY: Infinity, minZ: Infinity,
      maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity
    });
  }

  function dimensionsFor(bounds) {
    return {
      x: bounds.maxX - bounds.minX + 1,
      y: bounds.maxY - bounds.minY + 1,
      z: bounds.maxZ - bounds.minZ + 1
    };
  }

  function formatBounds(bounds) {
    if (!bounds) return "—";
    return "X " + bounds.minX + "–" + bounds.maxX +
      " · Y " + bounds.minY + "–" + bounds.maxY +
      " · Z " + bounds.minZ + "–" + bounds.maxZ;
  }

  function currentOffset() {
    return {
      x: offsetInputs[0].valueAsNumber,
      y: offsetInputs[1].valueAsNumber,
      z: offsetInputs[2].valueAsNumber
    };
  }

  function calculateDestination(offset) {
    if (!sourceBounds) return null;
    return {
      minX: sourceBounds.minX + offset.x,
      minY: sourceBounds.minY + offset.y,
      minZ: sourceBounds.minZ + offset.z,
      maxX: sourceBounds.maxX + offset.x,
      maxY: sourceBounds.maxY + offset.y,
      maxZ: sourceBounds.maxZ + offset.z
    };
  }

  function settingsError(offset) {
    if (!offsetInputs.every((input) => input.value.trim() !== "")) {
      return "Enter an X, Y and Z offset.";
    }
    if (!Object.values(offset).every(Number.isInteger)) {
      return "Offsets must be whole numbers measured in blocks.";
    }
    if (Object.values(offset).some((value) => Math.abs(value) > 256)) {
      return "Each offset must be between -256 and 256 blocks.";
    }
    if (!sourceBounds || !currentData?.size) return "The structure bounds are unavailable.";
    const destination = calculateDestination(offset);
    const size = currentData.size;
    if (destination.minX < 0 || destination.minY < 0 || destination.minZ < 0 ||
        destination.maxX >= size.x || destination.maxY >= size.y ||
        destination.maxZ >= size.z) {
      return "The destination would extend outside the workspace. Reduce the offset or increase the workspace dimensions.";
    }
    if (offset.x === 0 && offset.y === 0 && offset.z === 0) {
      return "Enter a non-zero offset before applying Move.";
    }
    return "";
  }

  function updateLivePreview() {
    if (!currentData || !sourceBounds) return;
    const offset = currentOffset();
    const destination = calculateDestination(offset);
    const dims = dimensionsFor(sourceBounds);
    const error = settingsError(offset);

    offsetInputs.forEach((input) => {
      const invalid = input.value.trim() === "" || !Number.isInteger(input.valueAsNumber) ||
        Math.abs(input.valueAsNumber) > 256;
      input.setCustomValidity(invalid ? "Enter a whole-number offset from -256 to 256." : "");
    });

    targetBoundsOutput.textContent = formatBounds(destination);
    offsetSummary.textContent = "OFFSET · X " + offset.x + " · Y " + offset.y + " · Z " + offset.z;
    previewRange.textContent = "X " + destination.minX + "–" + destination.maxX +
      " · Y " + destination.minY + "–" + destination.maxY +
      " · Z " + destination.minZ + "–" + destination.maxZ;
    previewDimensions.textContent = currentData.size.x + " × " +
      currentData.size.y + " × " + currentData.size.z;
    applyButton.disabled = Boolean(error);
    preview?.updateOffset(offset);

    if (error) {
      setStatus(error, true);
    } else {
      setStatus("Destination fits the workspace · " + currentData.blocks.length.toLocaleString() +
        " blocks will move together.");
    }

    dimensionsOutput.textContent = dims.x + " × " + dims.y + " × " + dims.z + " blocks";
  }

  function refreshPreview() {
    if (!dialog.open || !currentData || !window.BedrockBuilder?.ready) return;
    disposePreview();
    try {
      preview = window.BedrockBuilder.createStructurePreview(canvas, {
        showBoundingBox: true,
        offset: currentOffset(),
        settings: {
          size: currentData.size,
          placement: currentData.origin || [0, 0, 0],
          coordinateMode: currentData.coordinateMode || "relative"
        }
      });
    } catch (error) {
      setStatus(error.message || "The move preview could not be started.", true);
    }
  }

  function openMoveDialog() {
    const builder = window.BedrockBuilder;
    if (!builder?.ready) {
      setStatus("The builder is still loading. Try again in a moment.", true);
      return;
    }

    const data = builder.getSaveData();
    if (!Array.isArray(data.blocks) || !data.blocks.length) {
      setStatus("Add or import a structure before opening Move mode.", true);
      return;
    }

    currentData = data;
    sourceBounds = boundsFor(data.blocks);
    offsetInputs.forEach((input) => {
      input.min = "-256";
      input.max = "256";
      input.value = "0";
      input.setCustomValidity("");
    });

    sourceBoundsOutput.textContent = formatBounds(sourceBounds);
    countOutput.textContent = data.blocks.length.toLocaleString() + " BLOCKS";
    if (!dialog.open) dialog.showModal();
    updateLivePreview();
    requestAnimationFrame(refreshPreview);
  }

  function applyMove() {
    if (!window.BedrockBuilder?.ready || !currentData) {
      setStatus("The builder is not ready yet. Close this dialog and try again.", true);
      return;
    }
    const offset = currentOffset();
    const error = settingsError(offset);
    if (error) {
      setStatus(error, true);
      return;
    }

    applyButton.disabled = true;
    const result = window.BedrockBuilder.moveStructure(offset);
    if (!result?.ok) {
      setStatus(result?.error || "The structure could not be moved.", true);
      applyButton.disabled = false;
      return;
    }

    setStatus("Moved " + result.moved.toLocaleString() + " blocks successfully.");
    dialog.close();
  }

  offsetInputs.forEach((input) => {
    input.addEventListener("input", updateLivePreview);
    input.addEventListener("change", updateLivePreview);
  });
  resetButton.addEventListener("click", () => {
    offsetInputs.forEach((input) => { input.value = "0"; });
    updateLivePreview();
  });
  applyButton.addEventListener("click", applyMove);
  closeButton.addEventListener("click", () => dialog.close());
  cancelButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", disposePreview);
  window.addEventListener("bv:open-structure-move", openMoveDialog);
})();