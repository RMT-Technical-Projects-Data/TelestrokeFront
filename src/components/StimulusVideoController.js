import React, { useState } from "react";
import { toast } from "react-toastify";

const StimulusVideoController = ({ onStart, locked = false }) => {
  const [stimulusType, setStimulusType] = useState("");
  const [shape, setShape] = useState("");
  const [videoSpeed, setVideoSpeed] = useState(2);

  const getSpeedLabel = (value) => {
    if (value > 70) return "fast";
    if (value > 40) return "medium";
    return "slow";
  };

  const canStart = Boolean(stimulusType && shape) && !locked;

  const handleStart = () => {
    if (!stimulusType || !shape) {
      toast.warn("Select both stimulus type and shape before starting");
      return;
    }
    onStart?.({
      stimulus_type: stimulusType,
      shape,
      speed: getSpeedLabel(videoSpeed),
      stop: false,
    });
  };

  return (
    <div className="ts-exam-control-stack">
      <div className="ts-exam-inline-field ts-exam-inline-field-stack">
        <label htmlFor="stimulus-type">Stimulus Type</label>
        <select
          id="stimulus-type"
          value={stimulusType}
          disabled={locked}
          onChange={(e) => setStimulusType(e.target.value)}
          className="ts-input"
        >
          <option value="" disabled>
            Select Type
          </option>
          <option value="3">Horizontal</option>
          <option value="2">Vertical</option>
          <option value="1">H-Shape</option>
        </select>
      </div>

      <div className="ts-exam-inline-field ts-exam-inline-field-stack">
        <label htmlFor="stimulus-shape">Shape</label>
        <select
          id="stimulus-shape"
          value={shape}
          disabled={locked}
          onChange={(e) => setShape(e.target.value)}
          className="ts-input"
        >
          <option value="" disabled>
            Select Shape
          </option>
          <option value="Circle">Circle</option>
          <option value="Square">Square</option>
          <option value="Star">Star</option>
        </select>
      </div>

      <div className="ts-exam-field-box ts-exam-play-box">
        <div className="ts-exam-speed">
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={videoSpeed}
            className="slider"
            disabled={locked}
            onChange={(e) => setVideoSpeed(e.target.value)}
          />
          <span>{getSpeedLabel(videoSpeed)}</span>
        </div>
      </div>

      <button
        type="button"
        className="ts-btn ts-btn-primary"
        disabled={!canStart}
        onClick={handleStart}
      >
        {locked ? "Started" : "Start"}
      </button>
    </div>
  );
};

export default StimulusVideoController;
