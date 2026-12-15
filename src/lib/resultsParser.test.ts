import { describe, expect, it } from "vitest";
import { parseResultsText } from "./resultsParser";
const players = [
  { id:"team-a",nome_completo:"Cruzeirão cabuloso",nick_playroom:"reginaldovales / wender.Andrade",is_team:true,grupo:"21" },
  { id:"team-b",nome_completo:"Tropa do kakau",nick_playroom:"Hapolo / Kakau",is_team:true,grupo:"8" },
];
const teamMembers = [
  {team_id:"team-a",member_nome:"Reginaldo",member_nick:"reginaldovales"},
  {team_id:"team-a",member_nome:"Wender",member_nick:"wender.Andrade"},
  {team_id:"team-b",member_nome:"Edson",member_nick:"Hapolo"},
  {team_id:"team-b",member_nome:"Kauã",member_nick:"Kakau"},
];
const text = `16 avos, MESA 11:

18/09 14:00

Pontuações:

reginaldovales e wender.Andrade: 5600.

Hapolo e Kakau: 1800.

reginaldovales e wender.andrade ganharam a partida!`;
describe("importação de resultados de duplas", () => {
 it("reconhece o exemplo dos 16 avos com membros de grupos diferentes", () => {
  const blocks=parseResultsText(text,players,{teamMembers,requireSameGroup:false});
  expect(blocks).toHaveLength(1);
  expect(blocks[0].errors).toEqual([]);
  expect(blocks[0].players.map(p=>[p.playerId,p.pontosMesa,p.pontosJogo])).toEqual([["team-a",5600,3],["team-b",1800,0]]);
  expect(blocks[0].data).toBe("18/09");expect(blocks[0].horario).toBe("14:00");
 });
 it("mantém a validação de grupos na fase de grupos", () => {
  expect(parseResultsText(text,players,{teamMembers,requireSameGroup:true})[0].errors.join()).toContain("grupos diferentes");
 });
 it("não escolhe uma dupla quando o nome é ambíguo", () => {
  const duplicate={...players[0],id:"team-c"};
  const members=[...teamMembers,...teamMembers.filter(m=>m.team_id==='team-a').map(m=>({...m,team_id:'team-c'}))];
  const result=parseResultsText(text,[...players,duplicate],{teamMembers:members,requireSameGroup:false})[0];
  expect(result.errors.join()).toContain("Ambiguidade");
  expect(result.players.every(p=>p.playerId)).toBe(false);
 });
});

describe("importação de placares com zero", () => {
  it.each([
    [20, 0, false, [3, 0]],
    [0, 20, false, [0, 3]],
    [0, 20, true, [3, 0]],
    [0, 0, false, [0, 0]],
  ] as const)("preserva %i a %i sem W.O. (menor vence: %s)", (a, b, lowerWins, pontos) => {
    const scores = text.split("reginaldovales e wender.andrade ganharam")[0]
      .replace("5600", String(a)).replace("1800", String(b));
    const [result] = parseResultsText(scores, players, { teamMembers, requireSameGroup: false, lowerWins });
    expect(result.players.map(p => p.penalidade)).toEqual([undefined, undefined]);
    expect(result.players.map(p => p.pontosMesa)).toEqual([a, b]);
    expect(result.players.map(p => p.pontosJogo)).toEqual(pontos);
    expect(result.errors).toEqual(a === b ? ["Vencedor não informado e pontuações empatadas."] : []);
  });

  it("respeita o vencedor declarado mesmo com zero pontos de mesa", () => {
    const [result] = parseResultsText(text.replace("5600", "0"), players, { teamMembers, requireSameGroup: false });
    expect(result.errors).toEqual([]);
    expect(result.players[0]).toMatchObject({ pontosMesa: 0, pontosJogo: 3, penalidade: undefined });
  });
});

describe("importação de jogos de fichas", () => {
  const players = [
    { id: "a", nome_completo: "Pablo", nick_playroom: "Pablo2020", grupo: "7" },
    { id: "b", nome_completo: "Mano", nick_playroom: "mano123", grupo: "7" },
  ];
  const log = "Pablo2020 não tem fichas, está fora do jogo! [15:36:00]\n\nmano123 ganhou! [15:36:00]\n\nmano123: 8.";

  it("usa o vencedor anunciado e atribui zero sem penalidade ao jogador sem fichas", () => {
    const results = parseResultsText(log, players, { lowerWins: true });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ grupo: "7", errors: [], horario: undefined, players: [
      { playerId: "b", pontosMesa: 8, pontosJogo: 3, penalidade: undefined },
      { playerId: "a", pontosMesa: 0, pontosJogo: 0, penalidade: undefined },
    ] });
  });

  it("aceita sem horários do jogo e preserva a data e hora informadas separadamente", () => {
    const results = parseResultsText("15/12 19:00\n" + log.replaceAll(" [15:36:00]", "") + "\n" + log, players);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ data: "15/12", horario: "19:00", errors: [] });
    expect(results[1]).toMatchObject({ data: undefined, horario: undefined, errors: [] });
  });

  it("bloqueia um placar de outro jogador e mantém a validação do grupo", () => {
    expect(parseResultsText(log.replace("mano123: 8", "Pablo2020: 8"), players)[0].errors.join()).toContain("vencedor");
    expect(parseResultsText(log, [players[0], { ...players[1], grupo: "8" }], { requireSameGroup: true })[0].errors.join()).toContain("grupos diferentes");
  });
});

describe("importação de placares em uma linha", () => {
  const players = [
    { id: "winner", nome_completo: "Matheus", nick_playroom: "matheusraeski", grupo: "5" },
    { id: "opponent", nome_completo: "Mandrake", nick_playroom: "mandrackaos", grupo: "5" },
  ];

  it("detecta o grupo e usa o vencedor declarado no texto", () => {
    const [result] = parseResultsText("matheusraeski ganhou de 20 a 12 de mandrackaos!", players, { lowerWins: true });
    expect(result.errors).toEqual([]);
    expect(result.grupo).toBe("5");
    expect(result.players.map(p => [p.playerId, p.pontosMesa, p.pontosJogo])).toEqual([
      ["winner", 20, 3], ["opponent", 12, 0],
    ]);
  });

  it("reconhece vários resultados e aceita zero como pontuação de mesa", () => {
    const results = parseResultsText("08/08 16:00\nmandrackaos venceu de 8 a 0 de MATHEUSRAESKI.\nmatheusraeski ganhou de 20 a 12 de mandrackaos!", players);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ data: "08/08", horario: "16:00", errors: [] });
    expect(results[0].players[1]).toMatchObject({ playerId: "winner", pontosMesa: 0, pontosJogo: 0, penalidade: undefined });
    expect(results[1].data).toBeUndefined();
  });

  it("mantém a validação de jogadores de grupos diferentes", () => {
    const [result] = parseResultsText("matheusraeski ganhou de 20 a 12 de mandrackaos!", [players[0], { ...players[1], grupo: "6" }]);
    expect(result.errors.join()).toContain("grupos diferentes");
  });
});
