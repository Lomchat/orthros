// Java 26.4 (778) overlay on the pinned 26.3 schema. Packet and registry IDs
// are from Mojang's data generator reports. Wire fields were checked against
// the server's packet codecs and ViaVersion 5.13.0's 26.3 to 26.4 mapping.

const field = (name, type) => ({ name, type })
const container = (...fields) => ['container', fields]
const list = (type) => ['array', { countType: 'varint', type }]
const option = (type) => ['option', type]
const mapper = (type, names) => ['mapper', { type, mappings: Object.fromEntries(names.entries()) }]
const when = (compareTo, fields) => ['switch', { compareTo, fields, default: 'void' }]
const hex = (id) => '0x' + id.toString(16).padStart(2, '0')
const mcNames = (names) => names.split(/\s+/).filter(Boolean).map(name => 'minecraft:' + name)

const commandArguments = mcNames(`
  angle block_pos block_predicate block_state bool column_pos component
  context_float_provider context_int_provider dialog dimension double entity
  entity_anchor feature float float_range function game_profile gamemode
  greedy_string heightmap hex_color int_range integer item_predicate item_slot
  item_slots item_stack long loot_modifier loot_predicate loot_table message
  nbt_compound_tag nbt_path nbt_tag objective objective_criteria operation particle
  pattern quoted_string resource resource_location resource_or_tag resource_selector
  rotation score_holder scoreboard_slot slot_source style swing_animation swizzle
  team team_color template_mirror template_rotation time uuid vec2 vec3 word
`)

const suggestionTypes = mcNames('ask_server available_sounds summonable_entities post_effects literal')

function patchCommands (types) {
  const argumentNode = types.command_node[1][3].type[1].fields[2][1]
  const [, parser, properties, suggestions] = argumentNode
  const oldProperties = properties.type[1].fields
  const argumentProperties = {
    ...oldProperties,
    ...Object.fromEntries(['bool', 'double', 'float', 'integer', 'long'].map(type =>
      ['minecraft:' + type, oldProperties['brigadier:' + type]])),
    'minecraft:time': oldProperties['brigadier:integer'],
    'minecraft:vec2': container(field('centerIntegers', 'bool')),
    'minecraft:vec3': container(field('centerIntegers', 'bool')),
    'minecraft:pattern': container(field('pattern', 'string'), field('error', option('anonymousNbt')))
  }
  for (const type of mcNames('context_float_provider context_int_provider loot_modifier loot_predicate loot_table slot_source')) {
    argumentProperties[type] = container(field('context', 'varint'))
  }

  parser.type = mapper('varint', commandArguments)
  properties.type = when('parser', Object.fromEntries(commandArguments.map(id => [id, argumentProperties[id] ?? 'void'])))
  suggestions.type[1].fields[1] = mapper('varint', suggestionTypes)
  argumentNode.push(field('suggestionValues', when('suggestionType', { 'minecraft:literal': list('string') })))
}

function packetMap (types) {
  return types.packet[1][0].type[1].mappings
}

function addPacket (types, id, name, type) {
  const packets = packetMap(types)
  const fields = types.packet[1][1].type[1].fields
  if (packets[hex(id)] !== undefined || fields[name] !== undefined) throw new Error('Duplicate 26.4 packet ' + name)
  const typeName = 'packet_' + name
  packets[hex(id)] = name
  fields[name] = typeName
  types[typeName] = type
}

function patchLogin (login) {
  for (const { types } of [login.toClient, login.toServer]) {
    const ids = packetMap(types)
    const fields = types.packet[1][1].type[1].fields
    if (ids['0x01'] !== 'encryption_begin') throw new Error('Unexpected base login protocol')
    ids['0x01'] = 'login_key'
    delete fields.encryption_begin
    fields.login_key = 'restBuffer'
    delete types.packet_encryption_begin
  }
  login.toClient.types.packet_success[1].push(field('options', 'u8'))
  addPacket(login.toClient.types, 0x06, 'apply_options', container(field('options', 'u8')))
  addPacket(login.toServer.types, 0x05, 'options_applied', container())
}

function patchPlay (types) {
  const ids = packetMap(types)
  if (ids['0x02'] !== 'animation' || ids['0x32'] !== 'login') throw new Error('Unexpected base play protocol')
  const shifted = Object.entries(ids).map(([id, name]) => [hex(Number(id) + (Number(id) >= 0x02 ? 1 : 0)), name])
  types.packet[1][0].type[1].mappings = Object.fromEntries(shifted)
  addPacket(types, 0x02, 'add_entity_motion', container(field('entityId', 'varint'), field('impulse', 'lpVec3')))
  types.SpawnInfo[1] = types.SpawnInfo[1].filter(({ name }) => name !== 'hashedSeed' && name !== 'isDebug')
  types.SpawnInfo[1].find(({ name }) => name === 'gamemode').type[1].type = 'varint'
  types.SpawnInfo[1].find(({ name }) => name === 'previousGamemode').type = mapper('varint', ['none', 'survival', 'creative', 'adventure', 'spectator'])

  for (const name of ['packet_rel_entity_move', 'packet_entity_move_look']) {
    types[name][1].find(field => field.name === 'move').type = 'entityDelta26_4'
  }
  const syncFields = types.packet_sync_entity_position[1]
  syncFields[2].type[1].fields.stepped[1].push(field('startImmediately', 'bool'))
  syncFields.splice(5, 0, field('headYaw', 'f32'))

  types.packet_explosion[1] = types.packet_explosion[1].filter(({ name }) =>
    name !== 'playerKnockback' && name !== 'playSound')
  types.packet_explosion[1].find(({ name }) => name === 'explosionParticle').type = option('Particle')
  types.packet_explosion[1].find(({ name }) => name === 'sound').type = option('ItemSoundHolder')
}

/** Overlay one version only, keeping shared 26.3 protocol types unchanged. */
export function buildProtocol26_4 (protocol263) {
  const protocol = structuredClone(protocol263)
  const playTypes = protocol.play.toClient.types
  patchLogin(protocol.login)
  patchPlay(playTypes)
  patchCommands(protocol.types)
  protocol.types.entityDelta26_4 = 'native'
  protocol.types.packet_common_transfer[1].push(field('properties', list(container(
    field('name', 'string'), field('value', 'string')
  ))))
  addPacket(protocol.configuration.toClient.types, 0x15, 'declare_commands', playTypes.packet_declare_commands)
  return protocol
}
