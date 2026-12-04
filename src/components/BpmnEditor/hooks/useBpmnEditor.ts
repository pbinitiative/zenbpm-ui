import { useEffect, useRef, useCallback, useState } from 'react';
import Modeler from 'bpmn-js/lib/Modeler';
import {
  BpmnPropertiesPanelModule,
  BpmnPropertiesProviderModule,
} from 'bpmn-js-properties-panel';
import type { BpmnCanvas, BpmnEventBus } from '../types';
import { emptyDiagram } from '../utils.ts';
import { ZenBpmPropertiesProviderModule, normalizeZeebeXml } from '@pbinitiative/zenbpm-js-properties-panel';
import zenbpmModdleDescriptor from '@pbinitiative/zenbpm-bpmn-moddle';

interface UseBpmnEditorOptions {
  containerRef: React.RefObject<HTMLDivElement | null>;
  propertiesPanelRef: React.RefObject<HTMLDivElement | null>;
  initialXml?: string;
  onChange?: (xml: string) => void;
}

interface UseBpmnEditorResult {
  loading: boolean;
  error: string | null;
  getXml: () => Promise<string>;
  importXml: (xml: string) => Promise<void>;
  createNew: () => Promise<void>;
  updateZenFormProperty: (elementId: string, value: string) => void;
}

export function useBpmnEditor({
  containerRef,
  propertiesPanelRef,
  initialXml,
  onChange,
}: UseBpmnEditorOptions): UseBpmnEditorResult {
  const modelerRef = useRef<InstanceType<typeof Modeler> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const initialXmlLoadedRef = useRef(false);

  // Get current XML from modeler
  const getXml = useCallback(async (): Promise<string> => {
    if (!modelerRef.current) {
      throw new Error('Modeler not initialized');
    }
    const { xml } = await modelerRef.current.saveXML({ format: true });
    return xml || '';
  }, []);

  // Import XML into modeler
  const importXml = useCallback(async (xml: string): Promise<void> => {
    if (!modelerRef.current) {
      throw new Error('Modeler not initialized');
    }
    setLoading(true);
    setError(null);
    try {
      await modelerRef.current.importXML(normalizeZeebeXml(xml));
      const canvas = modelerRef.current.get('canvas') as BpmnCanvas;
      canvas.zoom('fit-viewport');
      setLoading(false);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to import diagram';
      setError(errorMessage);
      setLoading(false);
      throw err;
    }
  }, []);

  // Create new empty diagram
  const createNew = useCallback(async (): Promise<void> => {
    await importXml(emptyDiagram());
  }, [importXml]);

  // Update the ZEN_FORM zenbpm:Input mapping on a user task element.
  // Stores the form JSON as a FEEL string literal so it becomes a
  // process variable at runtime — no deploy-time transformation needed.
  const updateZenFormProperty = useCallback((elementId: string, value: string) => {
    const modeler = modelerRef.current;
    if (!modeler) return;

    /* eslint-disable @typescript-eslint/no-explicit-any */
    const elementRegistry = modeler.get('elementRegistry') as any;
    const commandStack = modeler.get('commandStack') as any;
    const bpmnFactory = modeler.get('bpmnFactory') as any;

    const element = elementRegistry.get(elementId);
    if (!element) return;

    // Minify and convert to FEEL string literal
    let minified = value;
    try {
      minified = JSON.stringify(JSON.parse(value));
    } catch {
      // use raw value
    }
    const feelSource = '="' + minified.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

    const bo = element.businessObject;
    const commands: any[] = [];

    let extensionElements = bo.extensionElements;
    if (!extensionElements) {
      extensionElements = bpmnFactory.create('bpmn:ExtensionElements', { values: [] });
      extensionElements.$parent = bo;
      commands.push({
        cmd: 'element.updateModdleProperties',
        context: { element, moddleElement: bo, properties: { extensionElements } },
      });
    }

    let ioMapping = (extensionElements.values || []).find(
      (e: any) => e.$type === 'zenbpm:IoMapping',
    );
    if (!ioMapping) {
      ioMapping = bpmnFactory.create('zenbpm:IoMapping', {
        inputParameters: [],
        outputParameters: [],
      });
      ioMapping.$parent = extensionElements;
      commands.push({
        cmd: 'element.updateModdleProperties',
        context: {
          element,
          moddleElement: extensionElements,
          properties: { values: [...(extensionElements.values || []), ioMapping] },
        },
      });
    }

    const inputs = ioMapping.inputParameters || [];
    const existingInput = inputs.find((p: any) => p.target === 'ZEN_FORM');

    if (existingInput) {
      commands.push({
        cmd: 'element.updateModdleProperties',
        context: { element, moddleElement: existingInput, properties: { source: feelSource } },
      });
    } else {
      const newInput = bpmnFactory.create('zenbpm:Input', {
        source: feelSource,
        target: 'ZEN_FORM',
      });
      newInput.$parent = ioMapping;
      commands.push({
        cmd: 'element.updateModdleProperties',
        context: {
          element,
          moddleElement: ioMapping,
          properties: { inputParameters: [...inputs, newInput] },
        },
      });
    }

    if (commands.length > 0) {
      commandStack.execute('properties-panel.multi-command-executor', commands);
    }
    /* eslint-enable @typescript-eslint/no-explicit-any */
  }, []);

  // Initialize modeler once on mount
  useEffect(() => {
    let mounted = true;
    let modeler: InstanceType<typeof Modeler> | null = null;

    const initModeler = async () => {
      if (!containerRef.current || !propertiesPanelRef.current) return;

      // Wait a frame for container to have dimensions
      await new Promise((resolve) => requestAnimationFrame(resolve));

      if (!mounted || !containerRef.current || !propertiesPanelRef.current) return;

      // Check container has dimensions
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        // Wait a bit more
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (!mounted || !containerRef.current) return;
      }

      // Create standard modeler with properties panel
      modeler = new Modeler({
        container: containerRef.current,
        propertiesPanel: {
          parent: propertiesPanelRef.current,
        },
        additionalModules: [
          BpmnPropertiesPanelModule,
          BpmnPropertiesProviderModule,
          ZenBpmPropertiesProviderModule,
        ],
        moddleExtensions: {
          zenbpm: zenbpmModdleDescriptor
        }
      });

      modelerRef.current = modeler;

      // Setup change listener
      const eventBus = modeler.get('eventBus') as BpmnEventBus;
      eventBus.on('commandStack.changed', () => {
        const currentModeler = modelerRef.current;
        if (onChange && currentModeler) {
          void (async () => {
            try {
              const { xml } = await currentModeler.saveXML({ format: true });
              if (xml) {
                onChange(xml);
              }
            } catch {
              // Ignore errors during save
            }
          })();
        }
      });

      // Load initial diagram
      try {
        const xmlToLoad = initialXml || emptyDiagram();
        await modeler.importXML(normalizeZeebeXml(xmlToLoad));
        initialXmlLoadedRef.current = true;

        if (!mounted) return;

        const canvas = modeler.get('canvas') as BpmnCanvas;
        canvas.zoom('fit-viewport');
        setLoading(false);
      } catch (err) {
        console.error('Failed to load BPMN diagram:', err);
        if (!mounted) return;
        const errorMessage = err instanceof Error ? err.message : 'Failed to load diagram';
        setError(errorMessage);
        setLoading(false);
      }
    };

    void initModeler();

    return () => {
      mounted = false;
      if (modelerRef.current) {
        modelerRef.current.destroy();
        modelerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only run once on mount

  // Handle initialXml changes after initial load
  useEffect(() => {
    if (!initialXmlLoadedRef.current || !modelerRef.current) return;

    // Only reload if initialXml prop changed after initial load
    const loadXml = async () => {
      if (!modelerRef.current) return;
      setLoading(true);
      try {
        const xmlToLoad = initialXml || emptyDiagram();
        await modelerRef.current.importXML(normalizeZeebeXml(xmlToLoad));
        const canvas = modelerRef.current.get('canvas') as BpmnCanvas;
        canvas.zoom('fit-viewport');
        setLoading(false);
      } catch (err) {
        console.error('Failed to reload BPMN diagram:', err);
        const errorMessage = err instanceof Error ? err.message : 'Failed to load diagram';
        setError(errorMessage);
        setLoading(false);
      }
    };

    void loadXml();
  }, [initialXml]);

  return {
    loading,
    error,
    getXml,
    importXml,
    createNew,
    updateZenFormProperty,
  };
}
