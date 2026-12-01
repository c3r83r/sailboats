package com.sailboats.fleet.web;

import com.sailboats.fleet.domain.BoatEntity;
import com.sailboats.fleet.repository.BoatRepository;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.http.HttpStatus;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@Validated
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/fleet/boats")
public class BoatController {

    private final BoatRepository boatRepository;

    @GetMapping
    public List<BoatEntity> all() {
        // Bounded: never stream a whole table to a client.
        return boatRepository.findAll(PageRequest.of(0, 100, Sort.by(Sort.Direction.DESC, "id"))).getContent();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public BoatEntity create(@RequestBody @Valid CreateBoatRequest request) {
        BoatEntity entity = new BoatEntity();
        entity.setCode(request.code());
        entity.setSkipper(request.skipper());
        entity.setBoatClass(request.boatClass());
        return boatRepository.save(entity);
    }

    public record CreateBoatRequest(
        @NotBlank @Size(max = 64) String code,
        @NotBlank @Size(max = 120) String skipper,
        @NotBlank @Size(max = 80) String boatClass
    ) {
    }
}
