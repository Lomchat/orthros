// The game's 26.4 ItemStackTemplate codecs and numeric registries. See DispenseBehavior, TooltipDisplay,
// Consumable, Equippable, ParticleTypes and their options in the pinned server, and its registries.json report.
export function patchWorldProtocol26_4(protocol, registryNames) {
  const types = protocol.types;
  const mapper = (name) => Object.fromEntries(registryNames(name).map((key, id) => [id, key]));
  types.SlotComponentType[1].mappings = mapper('data_component_type');
  const components = types.SlotComponent[1].find(field => field.name === 'data').type[1].fields;
  components.dispense_behavior = 'anonymousNbt';
  components.tooltip_display[1].unshift({ name: 'splitLines', type: 'bool' });
  for (const [component, fields] of [['consumable', ['sound']], ['equippable', ['sound', 'shearingSound']]]) {
    for (const field of components[component][1]) if (fields.includes(field.name)) field.type = ['option', field.type];
  }
  types.Particle[1].find(field => field.name === 'type').type[1].mappings = mapper('particle_type');
  // WaterCurrentDownParticleOptions, BubbleColumnUpParticleOptions: a float each, where 26.3 has nothing.
  Object.assign(types.Particle[1].find(field => field.name === 'data').type[1].fields, {
    current_down: ['container', [{ name: 'radius', type: 'f32' }]],
    bubble_column_up: ['container', [{ name: 'popChance', type: 'f32' }]],
  });
  return protocol;
}
